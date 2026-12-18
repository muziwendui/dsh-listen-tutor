#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
xcrun swiftc Sources/{VoiceCore,HTTPProtocol}.swift Tests/Offline.swift -o build/offline
build/offline
