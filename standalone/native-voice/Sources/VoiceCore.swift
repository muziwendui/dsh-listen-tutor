import Foundation
import CoreFoundation

// Pure, deterministic protocol/state logic. No audio, permissions, sockets or disk I/O.
enum VoiceFailure: Error { case invalid(String) }

struct VoiceAnchor {
    let sessionId: String
    let courseKey: String
    let time: Double
    let duration: Double
    let rate: Double
    let paused: Bool
    let seeking: Bool
    var suspended: Bool { paused || seeking }
    let received: Double
    let seekSerial: Int

    static func parse(_ object: [String: Any], now: Double) throws -> VoiceAnchor {
        guard let id = object["sessionId"] as? String, UUID(uuidString: id) != nil,
              let key = object["courseKey"] as? String,
              key.range(of: "^BV[0-9A-Za-z]{10}:p[1-9][0-9]{0,3}$", options: .regularExpression) != nil,
              let time = number(object["time"]), let duration = number(object["duration"]),
              let rate = number(object["rate"]), let paused = boolean(object["paused"]),
              (1...86400).contains(duration), (0...duration).contains(time), (0.25...4).contains(rate)
        else { throw VoiceFailure.invalid("Invalid video session or time anchor.") }
        let serial = try integer(object["seekSerial"] ?? 0)
        guard let seeking = boolean(object["seeking"] ?? false) else { throw VoiceFailure.invalid("Invalid seeking flag.") }
        return VoiceAnchor(sessionId: id.lowercased(), courseKey: key, time: time,
                           duration: duration, rate: rate, paused: paused, seeking: seeking, received: now, seekSerial: serial)
    }

    func videoTime(at hostTime: Double) -> Double {
        min(duration, max(0, time + (suspended ? 0 : max(0, hostTime - received) * rate)))
    }
}

private func number(_ value: Any?) -> Double? {
    guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue.isFinite else { return nil }
    return n.doubleValue
}
private func boolean(_ value: Any?) -> Bool? {
    guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
    return n.boolValue
}
func integer(_ value: Any?) throws -> Int {
    guard let d = number(value), d >= 0, d <= 9_007_199_254_740_991, d.rounded(.down) == d else {
        throw VoiceFailure.invalid("Invalid nonnegative integer.")
    }
    return Int(d)
}

struct VoiceSegment {
    let id: Int
    let t0: Double
    let t1: Double
    let text: String
    var json: [String: Any] { ["id": id, "t0": t0, "t1": t1, "text": text, "uncertain": true] }
}

final class VoiceSession {
    private(set) var anchor: VoiceAnchor?
    private(set) var state = "idle"
    private(set) var message = "请先配对，然后在 Safari 视频页绑定当前课。"
    private(set) var authorized = false
    private(set) var epoch: UInt64 = 0
    private(set) var segments: [VoiceSegment] = []
    private(set) var heartbeat: Double = 0
    private(set) var draft = ""
    private(set) var finishing: UInt64?
    private var nextID = 1

    var shouldCapture: Bool { authorized && anchor?.suspended == false && state != "error" && state != "stopped" }

    func handle(_ object: [String: Any], now: Double) throws -> [String: Any] {
        expire(now: now)
        guard let op = object["op"] as? String else { throw VoiceFailure.invalid("Missing command.") }
        if op == "status" { return ["ok": true, "version": 1, "state": state, "message": message] }
        if op == "bind" {
            let new = try VoiceAnchor.parse(object, now: now)
            invalidate()
            anchor = new; heartbeat = now; segments.removeAll(); nextID = 1
            state = "waiting"; message = "已绑定。请核对课程，确认其他页面静音后开始。"
            return snapshot(after: 0)
        }
        guard let current = anchor, let id = object["sessionId"] as? String,
              id.lowercased() == current.sessionId, object["courseKey"] as? String == current.courseKey else {
            throw VoiceFailure.invalid("Session mismatch. Bind the intended video again.")
        }
        if op == "stop" {
            stop("已停止，助手内的转写已清空。")
            return ["ok": true]
        }
        guard op == "sync" else { throw VoiceFailure.invalid("Unknown command.") }
        let new = try VoiceAnchor.parse(object, now: now)
        let after = try integer(object["after"])
        // Replaced/stopped sessions cannot be resurrected by a heartbeat.
        if state != "stopped" && state != "error" {
            guard abs(current.duration - new.duration) <= 2 else {
                stop("视频时长变化，请重新确认课程并绑定。")
                return snapshot(after: after)
            }
            heartbeat = now
            let discontinuity = current.suspended != new.suspended || current.rate != new.rate ||
                current.seekSerial != new.seekSerial ||
                abs(new.time - current.videoTime(at: now)) > 0.75
            if discontinuity {
                // Only a plain pause may finish the audio already buffered before that pause.
                let drain = shouldCapture && new.paused && !new.seeking &&
                    current.seekSerial == new.seekSerial && current.rate == new.rate
                finishing = drain ? epoch : nil
                if !drain { draft = "" }
                epoch &+= 1
            }
            anchor = new
            if authorized {
                state = new.suspended ? "paused" : (discontinuity ? "waiting" : state)
                if new.suspended { message = "暂停或定位中。继续播放后将恢复跟听。" }
                else if discontinuity { message = "正在按新的播放位置启动转写…" }
            }
        }
        return snapshot(after: after)
    }

    @discardableResult func approve(acknowledged: Bool, now: Double) -> Bool {
        expire(now: now)
        guard acknowledged, anchor != nil, state == "waiting", !authorized else { return false }
        authorized = true; epoch &+= 1
        state = anchor!.suspended ? "paused" : "waiting"
        message = anchor!.suspended ? "已授权，等待视频播放。暂停期间不采集声音。" : "正在启动本地转写…"
        return true
    }

    func markRecording(epoch expected: UInt64) {
        guard expected == epoch, shouldCapture else { return }
        state = "recording"; message = "正在采集整个 Safari 的声音。转写时间为估算。"
    }

    @discardableResult func expire(now: Double) -> Bool {
        guard anchor != nil, state != "stopped", state != "error", now - heartbeat >= 8 else { return false }
        stop("已断开 8 秒，跟听已停止。请重新绑定并开始。")
        return true
    }

    func stop(_ reason: String) {
        invalidate(); segments.removeAll(); state = "stopped"; message = reason
    }
    func fail(_ reason: String) {
        invalidate(); segments.removeAll(); state = "error"; message = reason
    }
    private func invalidate() {
        authorized = false; epoch &+= 1; draft = ""; finishing = nil
    }

    func allowsResult(_ id: UInt64) -> Bool {
        (shouldCapture && epoch == id) || (authorized && state == "paused" && id == finishing)
    }
    func partial(epoch id: UInt64, text: String) {
        guard allowsResult(id) else { return }
        draft = String(text.prefix(500))
    }
    func didFinish(_ id: UInt64) {
        guard finishing == id else { return }
        finishing = nil
        if !draft.isEmpty { message = "暂停前有未定稿的文字，恢复播放前可回看核对。" }
    }

    func appendFinal(epoch expected: UInt64, text raw: String, audioStart: Double, audioEnd: Double,
                     epochVideoStart: Double, rate: Double) {
        guard allowsResult(expected), let anchor,
              audioStart.isFinite, audioEnd.isFinite, epochVideoStart.isFinite, rate.isFinite,
              audioStart >= 0, audioEnd >= audioStart else { return }
        var text = String(raw.trimmingCharacters(in: .whitespacesAndNewlines).prefix(4000))
        while text.utf16.count > 4000 { text.removeLast() }
        guard !text.isEmpty else { return }
        draft = ""
        let t0 = min(anchor.duration, max(0, epochVideoStart + audioStart * rate))
        let t1 = min(anchor.duration, max(t0, epochVideoStart + audioEnd * rate))
        segments.append(VoiceSegment(id: nextID, t0: t0, t1: t1, text: text)); nextID += 1
        if segments.count > 2000 { segments.removeFirst(segments.count - 2000) }
    }

    func snapshot(after: Int) -> [String: Any] {
        guard let anchor else { return ["ok": false, "error": "No video is bound."] }
        // Cap both count and serialized bytes, including worst-case JSON escaping/UTF-8.
        var selected: [[String: Any]] = []
        var bytes = 1024
        var cursor = after
        for segment in segments where segment.id > after {
            let json = segment.json
            let count = (try? JSONSerialization.data(withJSONObject: json).count) ?? 32_000
            if selected.count == 200 || bytes + count > 500_000 { break }
            selected.append(json); bytes += count + 1; cursor = segment.id
        }
        return ["ok": true, "version": 1, "sessionId": anchor.sessionId, "courseKey": anchor.courseKey,
                "state": state, "message": message, "segments": selected, "cursor": cursor,
                "draft": draft, "finishing": finishing != nil, "authorized": authorized]
    }
}
