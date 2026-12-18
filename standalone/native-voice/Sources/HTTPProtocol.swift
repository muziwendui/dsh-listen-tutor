import Foundation

struct LocalRequest {
    let body: Data
    let origin: String?
    let preflight: Bool
}

// Intentionally small HTTP/1.1 subset: one framed request per connection, no keep-alive.
enum LocalHTTP {
    static let host = "127.0.0.1:43187"
    static let maxBody = 16_384
    static let maxHeader = 8_192
    static let maxResponse = 512_000

    static func validOrigin(_ origin: String) -> Bool {
        origin.range(of: "^safari-web-extension://[A-Za-z0-9-]{1,128}$", options: .regularExpression) != nil
    }

    static func parse(_ data: Data, token: String) throws -> LocalRequest? {
        guard data.count <= maxHeader + maxBody else { throw VoiceFailure.invalid("Request too large.") }
        guard let separator = data.range(of: Data([13, 10, 13, 10])) else {
            if data.count > maxHeader { throw VoiceFailure.invalid("Headers too large.") }
            return nil
        }
        guard separator.lowerBound <= maxHeader,
              let head = String(data: data[..<separator.lowerBound], encoding: .ascii) else {
            throw VoiceFailure.invalid("Invalid headers.")
        }
        let lines = head.components(separatedBy: "\r\n")
        guard let first = lines.first else { throw VoiceFailure.invalid("Invalid request.") }
        let request = first.components(separatedBy: " ")
        guard request.count == 3, request[2] == "HTTP/1.1", request[1] == "/v1/command",
              request[0] == "POST" || request[0] == "OPTIONS" else {
            throw VoiceFailure.invalid("Only POST /v1/command is supported.")
        }
        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { throw VoiceFailure.invalid("Invalid header.") }
            let name = String(line[..<colon]).lowercased()
            let value = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
            guard !name.isEmpty, name.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }),
                  headers[name] == nil, value.utf8.allSatisfy({ $0 >= 32 && $0 < 127 }) else {
                throw VoiceFailure.invalid("Duplicate or malformed header.")
            }
            headers[name] = value
        }
        guard headers["host"] == host, headers["transfer-encoding"] == nil,
              headers["expect"] == nil, headers["cookie"] == nil else {
            throw VoiceFailure.invalid("Invalid host or request framing.")
        }
        let origin = headers["origin"]
        if let origin, !validOrigin(origin) { throw VoiceFailure.invalid("Origin is not a Safari extension.") }
        let preflight = request[0] == "OPTIONS"
        let length: Int
        if let raw = headers["content-length"] {
            guard !raw.isEmpty, raw.utf8.allSatisfy({ (48...57).contains($0) }),
                  let n = Int(raw), n <= maxBody else { throw VoiceFailure.invalid("Invalid content length.") }
            length = n
        } else if preflight { length = 0 }
        else { throw VoiceFailure.invalid("Content length required.") }
        let available = data.count - separator.upperBound
        guard available <= length else { throw VoiceFailure.invalid("Trailing request bytes are not permitted.") }
        if preflight {
            guard origin != nil, length == 0, headers["access-control-request-method"] == "POST" else {
                throw VoiceFailure.invalid("Invalid preflight.")
            }
            let requested = (headers["access-control-request-headers"] ?? "").lowercased().split(separator: ",").map {
                $0.trimmingCharacters(in: .whitespaces)
            }
            guard requested.allSatisfy({ ["authorization", "content-type"].contains($0) }) else {
                throw VoiceFailure.invalid("Unsupported preflight headers.")
            }
        } else {
            let contentType = headers["content-type"]?.lowercased().split(separator: ";").first?.trimmingCharacters(in: .whitespaces)
            guard contentType == "application/json", constantTimeEqual(headers["authorization"] ?? "", "Bearer " + token) else {
                throw VoiceFailure.invalid("JSON and a valid pairing token are required.")
            }
        }
        guard available == length else { return nil }
        return LocalRequest(body: Data(data[separator.upperBound...]), origin: origin, preflight: preflight)
    }

    static func constantTimeEqual(_ lhs: String, _ rhs: String) -> Bool {
        let a = Array(lhs.utf8), b = Array(rhs.utf8)
        guard a.count == b.count else { return false }
        var diff: UInt8 = 0
        for index in a.indices { diff |= a[index] ^ b[index] }
        return diff == 0
    }

    static func response(_ object: [String: Any], origin: String? = nil, status: Int = 200, preflight: Bool = false) -> Data {
        var body = (try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])) ?? Data("{\"ok\":false,\"error\":\"Encoding failed.\"}".utf8)
        if body.count > maxResponse { body = Data("{\"ok\":false,\"error\":\"Response exceeds limit.\"}".utf8) }
        var head = "HTTP/1.1 \(status) \(status == 200 ? "OK" : "Bad Request")\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: \(body.count)\r\nConnection: close\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n"
        if let origin, validOrigin(origin) {
            head += "Access-Control-Allow-Origin: \(origin)\r\nVary: Origin\r\n"
            if preflight { head += "Access-Control-Allow-Methods: POST\r\nAccess-Control-Allow-Headers: Authorization, Content-Type\r\nAccess-Control-Max-Age: 0\r\n" }
        }
        return Data((head + "\r\n").utf8) + body
    }
}
