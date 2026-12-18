import Foundation

@main
struct Offline {
    static func main() throws {
        var checks = 0
        func check(_ value: Bool, _ label: String) {
            precondition(value, label)
            checks += 1
        }
        let s = VoiceSession()
        var b: [String: Any] = [
            "sessionId":UUID().uuidString.lowercased(),"courseKey":"BV1234567890:p1",
            "op":"bind", "time":10.0, "duration":600, "rate":1.5, "paused":false, "seekSerial":0, "seeking":false
        ]
        _ = try s.handle(b, now: 0)
        check(s.state == "waiting" && !s.shouldCapture, "bind never starts")
        check(!s.approve(acknowledged:false, now:0), "require acknowledgement")
        check(s.approve(acknowledged:true, now:0), "local start")
        let first = s.epoch
        s.markRecording(epoch:first)
        s.partial(epoch:first,text:"未完成")
        check(s.snapshot(after:0)["draft"] as? String == "未完成" && s.segments.isEmpty, "preview only")
        func commit(_ eid: UInt64, _ text: String) {
            s.appendFinal(epoch:eid,text:text,audioStart:0.1,audioEnd:0.9,epochVideoStart:10,rate:1.5)
        }
        commit(first,"   ")
        check(s.segments.isEmpty,"silence")
        b["op"]="sync"; b["paused"]=true; b["time"]=11.5; b["after"]=0
        _ = try s.handle(b,now:1)
        check(!s.shouldCapture && s.state == "paused" && s.finishing == first, "pause seals input")
        commit(first, "老师的补充")
        s.didFinish(first)
        commit(first,"迟到重复")
        check(s.segments.count == 1 && s.draft.isEmpty, "drain once")
        check(s.segments[0].t0 == 10.15 && s.segments[0].t1 == 11.35, "video time at 1.5x")
        b["paused"]=false; _ = try s.handle(b,now:2)
        let second=s.epoch
        check(second != first && s.shouldCapture, "resume")
        s.partial(epoch:second,text:"待清空")
        b["seekSerial"]=1
        _ = try s.handle(b,now:2.05)
        commit(second,"旧位置")
        check(s.draft.isEmpty && s.segments.count == 1 && s.epoch != second, "tiny seeks invalidate drafts")
        let third=s.epoch
        b["rate"]=1
        _ = try s.handle(b,now:2.06)
        check(third != s.epoch, "rate change")
        for _ in 0..<209 { commit(s.epoch,"例子") }
        let snapshot=s.snapshot(after:0)
        check(snapshot["cursor"] as? Int == 200, "page cursor")
        check((s.snapshot(after:200)["segments"] as? [[String:Any]])?.count == 10, "next page")
        var other=b; other["courseKey"]="BV1234567890:p3"
        check((try? s.handle(other,now:4)) == nil, "other page rejected")
        check(s.expire(now:10.1) && s.segments.isEmpty && !s.authorized, "heartbeat")
        _ = try s.handle(b,now:11)
        check(!s.shouldCapture && !s.approve(acknowledged:true,now:11), "no resurrection")
        other["op"]="bind"; other["sessionId"]=UUID().uuidString.lowercased()
        _ = try s.handle(other,now:12)
        check(!s.authorized && s.segments.isEmpty, "rebind resets")
        b["op"]="stop"
        check((try? s.handle(b,now:12)) == nil && s.state == "waiting", "old stop rejected")
        let token=String(repeating:"a",count:64)
        let head="POST /v1/command HTTP/1.1\r\nHost: 127.0.0.1:43187\r\nAuthorization: Bearer \(token)\r\nContent-Type: application/json\r\nContent-Length: 2\r\n"
        let ok=head+"\r\n{}"
        check(try LocalHTTP.parse(Data(ok.utf8),token:token)?.body == Data("{}".utf8), "local frame")
        check(try LocalHTTP.parse(Data(ok.dropLast().utf8),token:token) == nil,"incomplete")
        for request in [head+"Origin: https://www.bilibili.com\r\n\r\n{}",ok+"X",head+"Content-Length: 2\r\n\r\n{}",ok.replacingOccurrences(of:token,with:"bad")] {
            do { _ = try LocalHTTP.parse(Data(request.utf8),token:token); fatalError("invalid request accepted") }
            catch { check(true, "rejected") }
        }
        print("\(checks) native offline assertions passed")
    }
}
