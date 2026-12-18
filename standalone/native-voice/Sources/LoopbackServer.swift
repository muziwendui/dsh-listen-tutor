import Foundation
import Network
import Security

@MainActor
final class LoopbackServer {
    private var listener: NWListener?
    private var peers: [UUID: HTTPPeer] = [:]
    private let token: String
    var command: (([String: Any]) -> [String: Any])?
    var ready: (() -> Void)?
    var failed: (() -> Void)?

    init(token: String) { self.token = token }

    static func newToken() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw VoiceFailure.invalid("Secure pairing token could not be created.")
        }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    func start() throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: 43187)
        parameters.allowLocalEndpointReuse = false
        let listener = try NWListener(using: parameters)
        self.listener = listener
        listener.stateUpdateHandler = { [weak self] state in
            MainActor.assumeIsolated {
                if case .ready = state { self?.ready?() }
                if case .failed = state { self?.stop(); self?.failed?() }
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            MainActor.assumeIsolated {
                guard let self, self.peers.count < 16 else { connection.cancel(); return }
                let id = UUID()
                let peer = HTTPPeer(connection: connection, token: self.token)
                self.peers[id] = peer
                peer.command = { [weak self] body in self?.command?(body) ?? ["ok": false, "error": "App is stopping."] }
                peer.closed = { [weak self] in self?.peers.removeValue(forKey: id) }
                peer.start()
            }
        }
        listener.start(queue: .main)
    }

    func stop() {
        listener?.cancel(); listener = nil
        let old = Array(peers.values); peers.removeAll()
        old.forEach { $0.close() }
    }
}

@MainActor
private final class HTTPPeer {
    let connection: NWConnection
    let token: String
    var command: (([String: Any]) -> [String: Any])?
    var closed: (() -> Void)?
    private var bytes = Data()
    private var done = false
    private var deadline: DispatchWorkItem?

    init(connection: NWConnection, token: String) { self.connection = connection; self.token = token }
    func start() {
        connection.start(queue: .main)
        let deadline = DispatchWorkItem { [weak self] in MainActor.assumeIsolated { self?.close() } }
        self.deadline = deadline
        DispatchQueue.main.asyncAfter(deadline: .now() + 4, execute: deadline)
        receive()
    }
    func receive() {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 8192) { [weak self] chunk, _, complete, error in
            MainActor.assumeIsolated {
                guard let self, !self.done else { return }
                if let chunk { self.bytes.append(chunk) }
                do {
                    if let request = try LocalHTTP.parse(self.bytes, token: self.token) {
                        let result: [String: Any]
                        if request.preflight { result = ["ok": true] }
                        else if let object = try JSONSerialization.jsonObject(with: request.body) as? [String: Any] {
                            result = self.command?(object) ?? ["ok": false, "error": "Unavailable."]
                        } else { throw VoiceFailure.invalid("JSON object required.") }
                        self.send(LocalHTTP.response(result, origin: request.origin, preflight: request.preflight))
                    } else if complete || error != nil { self.close() }
                    else { self.receive() }
                } catch {
                    // Parser errors are fixed safe text. Never serialize OS errors, headers or tokens.
                    self.send(LocalHTTP.response(["ok": false, "error": "Invalid local request."], status: 400))
                }
            }
        }
    }
    func send(_ response: Data) {
        done = true; bytes.removeAll()
        connection.send(content: response, completion: .contentProcessed { [weak self] _ in
            MainActor.assumeIsolated { self?.close() }
        })
    }
    func close() {
        done = true; deadline?.cancel(); deadline = nil; bytes.removeAll()
        connection.cancel(); let callback = closed; closed = nil; callback?()
    }
}
