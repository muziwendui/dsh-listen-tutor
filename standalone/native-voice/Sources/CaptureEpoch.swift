import Foundation
import AVFoundation
import CoreMedia
import ScreenCaptureKit
import Speech

// One disposable recognizer per timeline epoch. All mutable state stays on main.
// No microphone, screen output, recording output, URLSession, or audio files.
@MainActor
final class CaptureEpoch: NSObject, SCStreamOutput, SCStreamDelegate {
    let id: UInt64
    private var active = true
    private var stream: SCStream?
    private var analyzer: SpeechAnalyzer?
    private var converter: AnalyzerInputConverter?
    private var continuation: AsyncStream<AnalyzerInput>.Continuation?
    private var resultsTask: Task<Void, Never>?
    private var analysisTask: Task<Void, Never>?
    private var firstPTS: Double?
    private var videoStart: Double?
    private var rate: Double = 1
    var permit: (() -> Bool)?
    var anchorNow: (() -> VoiceAnchor?)?
    var final: ((String, Double, Double, Double, Double) -> Void)?
    var partial: ((String) -> Void)?
    private var draining = false
    var ready: (() -> Void)?
    var failed: ((String) -> Void)?

    init(id: UInt64) { self.id = id }
    private func check() throws {
        guard active, !Task.isCancelled, permit?() == true else { throw CancellationError() }
    }

    func start(locale identifier: String, terms: [String]) async {
        do {
            try check()
            guard SpeechTranscriber.isAvailable else {
                throw VoiceFailure.invalid("这台 Mac 无法使用本地语音识别。请检查系统与设备支持。")
            }
            guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: identifier)) else {
                throw VoiceFailure.invalid("此语言不支持本地识别，请选择其他语言。")
            }
            try check()
            let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults], attributeOptions: [])
            guard await AssetInventory.status(forModules: [transcriber]) == .installed else {
                throw VoiceFailure.invalid("本地语言包未安装。请点击「准备语言包」，完成后重新绑定。")
            }
            try check()
            guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
                throw VoiceFailure.invalid("未找到匹配的音频格式。")
            }
            try check()
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            self.analyzer = analyzer
            if !terms.isEmpty {
                let hints = AnalysisContext()
                hints.contextualStrings[.general] = terms
                do { try await analyzer.setContext(hints) }
                catch { throw VoiceFailure.invalid("无法设置术语提示。请清空术语后重新绑定。") }
                try check()
            }
            converter = AnalyzerInputConverter(analyzerFormat: format)
            try await analyzer.prepareToAnalyze(in: format)
            try check()
            let (inputs, continuation) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingOldest(64))
            self.continuation = continuation
            resultsTask = Task { [weak self] in
                do {
                    for try await result in transcriber.results {
                        guard let self, self.active, self.draining || self.permit?() == true else { return }
                        guard let start = self.videoStart else { continue }
                        guard result.isFinal else {
                            self.partial?(String(result.text.characters))
                            continue
                        }
                        self.final?(String(result.text.characters), result.range.start.seconds,
                                    CMTimeRangeGetEnd(result.range).seconds, start, self.rate)
                    }
                } catch {
                    guard let self, self.active else { return }
                    self.report("本地转写中断，请重新绑定。")
                }
            }
            analysisTask = Task { [weak self] in
                do { try await analyzer.start(inputSequence: inputs) }
                catch {
                    guard let self, self.active else { return }
                    self.report("本地语音分析失败，请重新绑定。")
                }
            }
            // This is the first API which may trigger the OS screen/system-audio consent.
            // It is reachable only following a GUI Start for the currently bound session.
            let content = try await SCShareableContent.current
            try check()
            let safari = content.applications.filter { $0.bundleIdentifier == "com.apple.Safari" }
            guard !safari.isEmpty, let display = content.displays.first else {
                throw VoiceFailure.invalid("请在 Safari 打开课程，并确保显示器已连接。")
            }
            let filter = SCContentFilter(display: display, including: safari, exceptingWindows: [])
            let config = SCStreamConfiguration()
            config.capturesAudio = true
            config.captureMicrophone = false
            config.excludesCurrentProcessAudio = true
            config.sampleRate = 48_000
            config.channelCount = 1
            // No screen output is attached. Keep unavoidable SCK video configuration minimal.
            config.width = 2; config.height = 2
            config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
            config.queueDepth = 3
            let stream = SCStream(filter: filter, configuration: config, delegate: self)
            try stream.addStreamOutput(self, type: .audio, sampleHandlerQueue: .main)
            self.stream = stream
            try check()
            try await stream.startCapture()
            // A stop/seek may have occurred while the OS was starting the stream.
            guard active, permit?() == true else { try? await stream.stopCapture(); return }
            ready?()
        } catch is CancellationError {
            await stop()
        } catch let VoiceFailure.invalid(message) {
            report(message); await stop()
        } catch {
            report("无法开始系统音频采集。请检查系统设置中的「隐私与安全性 → 屏幕与系统录音」权限，再重新绑定。")
            await stop()
        }
    }

    // Invalidates synchronously before awaiting SCK/Speech shutdown: stale callbacks cannot leak.
    func invalidate() {
        active = false
        continuation?.finish(); continuation = nil
        resultsTask?.cancel(); resultsTask = nil
        analysisTask?.cancel(); analysisTask = nil
        converter = nil; videoStart = nil; firstPTS = nil
    }
    func beginDrain() {
        draining = true
        if let converter, let inputs = try? converter.flush() {
            for input in inputs { _ = continuation?.yield(input) }
        }
        continuation?.finish()
    }
    func drain() async {
        let stream = self.stream; self.stream = nil
        if let stream { try? await stream.stopCapture() }
        if active, firstPTS != nil, let analyzer {
            do {
                try await analyzer.finalizeAndFinishThroughEndOfInput()
                await resultsTask?.value
            } catch { /* The unconfirmed draft stays visible until the next epoch. */ }
        }
        await stop()
    }
    func stop() async {
        invalidate()
        let stream = self.stream; self.stream = nil
        let analyzer = self.analyzer; self.analyzer = nil
        if let stream { try? await stream.stopCapture() }
        if let analyzer { await analyzer.cancelAndFinishNow() }
    }
    private func report(_ message: String) {
        guard active, !draining else { return }
        invalidate(); failed?(message)
    }

    nonisolated func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        // The output is explicitly registered on DispatchQueue.main.
        MainActor.assumeIsolated { consume(sampleBuffer, type: type) }
    }
    nonisolated func stream(_ stream: SCStream, didStopWithError error: Error) {
        Task { @MainActor [weak self] in
            self?.report("Safari 音频意外中断，请重新绑定。")
        }
    }
    private func consume(_ sample: CMSampleBuffer, type: SCStreamOutputType) {
        guard active, !draining, permit?() == true, type == .audio, sample.isValid,
              let description = sample.formatDescription,
              let format = AVAudioFormat(formatDescription: description),
              let converter else { return }
        let count = CMSampleBufferGetNumSamples(sample)
        guard count > 0, count <= 96_000,
              let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)) else { return }
        pcm.frameLength = AVAudioFrameCount(count)
        guard CMSampleBufferCopyPCMDataIntoAudioBufferList(sample, at: 0, frameCount: Int32(count), into: pcm.mutableAudioBufferList) == noErr else {
            report("无法读取 Safari 的音频格式。"); return
        }
        let pts = CMSampleBufferGetPresentationTimeStamp(sample).seconds
        guard pts.isFinite else { return }
        if firstPTS == nil {
            guard let anchor = anchorNow?(), !anchor.suspended else { return }
            firstPTS = pts; videoStart = anchor.videoTime(at: ProcessInfo.processInfo.systemUptime); rate = anchor.rate
        }
        guard let firstPTS else { return }
        let elapsed = pts - firstPTS
        guard elapsed >= 0, elapsed < 86400 else { report("音频时间中断，请重新绑定。"); return }
        do {
            let time = AVAudioTime(sampleTime: AVAudioFramePosition((elapsed * format.sampleRate).rounded()), atRate: format.sampleRate)
            for input in try converter.convert(pcm, at: time) {
                if case .dropped = continuation?.yield(input) {
                    report("转写速度跟不上播放，已停止。请调低倍速后重新绑定。"); return
                }
            }
        } catch { report("音频转换失败，已停止。") }
    }
}
