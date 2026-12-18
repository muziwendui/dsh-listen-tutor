import AppKit
import SwiftUI
import Speech
import Combine

@MainActor
final class VoiceController: ObservableObject {
    private let session = VoiceSession()
    private var server: LoopbackServer?
    private var capture: CaptureEpoch?
    private var launch: Task<Void, Never>?
    private var draining: CaptureEpoch?
    private var cleanup: Task<Void, Never>?
    private var pulse: Timer?
    private var token = ""
    private var now: Double { ProcessInfo.processInfo.systemUptime }
    @Published private(set) var connected = false
    @Published private(set) var copied = false
    @Published private(set) var state = "idle"
    @Published private(set) var message = "正在准备本机连接…"
    @Published private(set) var course = ""
    @Published private(set) var count = 0
    @Published private(set) var busy = false
    @Published private(set) var assetMessage = ""
    @Published var language = "zh-CN" { didSet { assetMessage = "" } }
    @Published var vocabulary = ""
    @Published var acknowledged = false
    @Published private(set) var authorized = false
    var canStart: Bool { connected && state == "waiting" && !authorized && acknowledged && !busy }
    var bound: Bool { ["waiting", "recording", "paused"].contains(state) }

    func connect() {
        guard server == nil else { return }
        do {
            token = try LoopbackServer.newToken()
            let local = LoopbackServer(token: token)
            local.ready = { [weak self] in self?.connected = true; self?.refresh() }
            local.failed = { [weak self] in self?.unavailable() }
            local.command = { [weak self] input in
                guard let self, self.connected else { return ["ok": false, "error": "尚未连接"] }
                defer { self.refresh() }
                do {
                    let output = try self.session.handle(input, now: self.now)
                    if input["op"] as? String == "bind" { self.acknowledged = false }
                    return output
                } catch { return ["ok": false, "error": "请求无效，请重新绑定当前课程"] }
            }
            server = local
            try local.start()
            let timer = Timer(timeInterval: 0.4, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated {
                    if let self, self.session.expire(now: self.now) { self.refresh() }
                }
            }
            RunLoop.main.add(timer, forMode: .common)
            pulse = timer
        } catch { unavailable() }
    }

    private func unavailable() {
        connected = false
        session.fail("本机服务启动失败。请检查 43187 端口是否被另一个助手占用，然后重新打开。")
        refresh()
    }
    func copyCode() {
        guard connected else { return }
        let board = NSPasteboard.general
        board.prepareForNewContents(with: .currentHostOnly)
        copied = board.setString(token, forType: .string)
        let stamp = board.changeCount
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(60))
            if board.changeCount == stamp { board.clearContents() }
            self?.copied = false
        }
    }
    func start() {
        guard canStart else { return }
        _ = session.approve(acknowledged: acknowledged, now: now)
        refresh()
    }
    func stop() {
        session.stop("已停止并清空助手内的转写。Safari 面板可单独清空。")
        refresh()
    }
    func shutdown() {
        pulse?.invalidate(); pulse = nil
        connected = false; server?.stop(); server = nil
        stop()
    }

    private func refresh() {
        state = session.state; message = session.message
        authorized = session.authorized
        if !bound { acknowledged = false }
        course = bound ? (session.anchor?.courseKey ?? "") : ""
        count = session.segments.count
        if let old = draining, session.finishing != old.id {
            old.invalidate()
            draining = nil
            Task { await old.stop() }
        }
        if let old = capture, !session.shouldCapture || old.id != session.epoch {
            launch?.cancel(); launch = nil; capture = nil
            if session.finishing == old.id {
                old.beginDrain()
                draining = old
                Task { [weak self] in
                    await old.drain()
                    guard let self, self.draining === old else { return }
                    self.draining = nil
                    self.session.didFinish(old.id)
                    self.refresh()
                }
            } else {
                old.invalidate()
                let prior = cleanup
                cleanup = Task { await prior?.value; await old.stop() }
            }
        }
        guard session.shouldCapture, capture == nil else { return }
        let id = session.epoch
        let worker = CaptureEpoch(id: id)
        capture = worker
        worker.permit = { [weak self] in
            guard let self else { return false }
            return self.session.epoch == id && self.session.shouldCapture && self.now - self.session.heartbeat < 8
        }
        worker.anchorNow = { [weak self] in self?.session.anchor }
        worker.ready = { [weak self] in self?.session.markRecording(epoch: id); self?.refresh() }
        worker.partial = { [weak self] text in self?.session.partial(epoch: id, text: text) }
        worker.final = { [weak self] text, start, end, anchor, rate in
            guard let self else { return }
            self.session.appendFinal(epoch: id, text: text, audioStart: start, audioEnd: end, epochVideoStart: anchor, rate: rate)
            self.count = self.session.segments.count
        }
        worker.failed = { [weak self] reason in
            guard let self, self.session.epoch == id else { return }
            self.session.fail(reason); self.refresh()
        }
        let prior = cleanup, selected = language
        let terms = vocabulary.components(separatedBy: CharacterSet(charactersIn: "，,、;；\n"))
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty && $0.count <= 48 }.prefix(60)
        launch = Task {
            await prior?.value
            guard !Task.isCancelled else { return }
            await worker.start(locale: selected, terms: Array(terms))
        }
    }

    // Only the explicit download button may install system speech resources.
    func prepareLanguage() async {
        guard !busy, !authorized else { return }
        busy = true
        defer { busy = false }
        assetMessage = "正在检查本地识别资源…"
        guard SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: language)) else {
            assetMessage = "此设备或语言暂不支持本地识别。"; return
        }
        let module = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
        do {
            if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
                assetMessage = "正在下载 Apple 语言包，完成前请保持联网。"
                try await request.downloadAndInstall()
            }
            assetMessage = await AssetInventory.status(forModules: [module]) == .installed
                ? "语言包已就绪。" : "语言包尚未就绪，请稍后重试。"
        } catch { assetMessage = "暂时无法下载，请检查网络和可用空间后重试。" }
    }
}

struct VoiceWindow: View {
    @StateObject private var model = VoiceController()
    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack {
                Image(systemName: "waveform.circle.fill").font(.system(size: 34)).foregroundStyle(.teal)
                VStack(alignment: .leading) {
                    Text("听课助手 · 本地转写").font(.title2.bold())
                    Text("Safari  /  0.2.0").foregroundStyle(.secondary)
                }
                Spacer()
                Label(model.connected ? "本机已就绪" : "未连接", systemImage: model.connected ? "checkmark.circle" : "circle")
            }
            Divider()
            HStack {
                Text("1   配对 Safari 扩展").bold()
                Spacer()
                Button(model.copied ? "已复制 · 再次复制" : "复制配对码") { model.copyCode() }
                    .disabled(!model.connected)
            }
            Text("粘贴到扩展设置中的「本次配对码」。重启助手后需要重新配对。").foregroundStyle(.secondary)
            HStack {
                Picker("识别语言", selection: $model.language) {
                    Text("普通话").tag("zh-CN")
                    Text("英语（美国）").tag("en-US")
                    Text("粤语（香港）").tag("yue-HK")
                }.frame(maxWidth: 225)
                Spacer()
                Button("准备语言包") { Task { await model.prepareLanguage() } }
            }.disabled(model.authorized || model.busy)
            Text(model.assetMessage.isEmpty ? "准备时可能下载 Apple 语言包。转写仅在本机完成。" : model.assetMessage)
                .foregroundStyle(.secondary)
            Divider()
            Text("2   在视频页绑定课程").bold()
            TextField("本课术语（选填）  如  肺泡压、胸膜腔、膈肌", text: $model.vocabulary)
                .textFieldStyle(.roundedBorder).disabled(model.authorized)
                .help("给本机识别提供提示，逗号或顿号分隔，最多 60 个短语。")
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Circle().fill(model.state == "recording" ? Color.red : Color.secondary).frame(width: 9, height: 9)
                    Text(model.course.isEmpty ? "未绑定" : model.course).monospaced().bold()
                    Spacer()
                    Text("已识别 \(model.count) 段").monospacedDigit()
                }
                Text(model.message).fixedSize(horizontal: false, vertical: true)
            }.padding(14).background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
            Text("3   核对取音范围").bold()
            Text("将采集所有 Safari 标签页和窗口的声音。不会打开麦克风或保存音频。视频恢复播放时，已授权的跟听会继续。")
                .fixedSize(horizontal: false, vertical: true)
            Toggle("我已暂停或静音其他 Safari 页面，确认仅播放这节课", isOn: $model.acknowledged)
                .toggleStyle(.checkbox).disabled(!model.bound || model.authorized)
            HStack {
                Button("停止跟听") { model.stop() }.disabled(!model.bound)
                Spacer()
                Button("开始本地转写") { model.start() }.buttonStyle(.borderedProminent).tint(.teal).disabled(!model.canStart)
            }
        }.padding(26).frame(width: 500)
            .onAppear { model.connect() }
            .onDisappear { model.shutdown() }
            .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in
                if model.bound { model.stop() }
            }
    }
}

final class VoiceDelegate: NSObject, NSApplicationDelegate {
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}
@main
struct ListenTutorVoice: App {
    @NSApplicationDelegateAdaptor(VoiceDelegate.self) var delegate
    var body: some Scene {
        Window("Listen Tutor Voice", id: "voice") { VoiceWindow() }.windowResizability(.contentSize)
    }
}
