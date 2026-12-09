import Foundation

enum SpeechError: LocalizedError {
    case input(String)
    case synthesis
    case alignment(String)
    case tooShort(track: String, minimum: Double)

    var errorDescription: String? {
        switch self {
        case .input(let message): return message
        case .synthesis: return "macOS 한국어 음성(Yuna)을 만들지 못했어요. 시스템 설정의 읽기 및 말하기에서 음성을 확인하세요."
        case .alignment(let text): return "음절의 위치를 추정하지 못했어요. 더 짧게 나눠 입력해 주세요. “\(text.prefix(32))”"
        case .tooShort(let track, let minimum): return "“\(track)” 대사에 \(String(format: "%.2f", minimum))초 이상을 지정해 주세요."
        }
    }
}

enum DurationChoice: String, Codable, CaseIterable, Identifiable, Sendable {
    case automatic = "자동"
    case two = "2초"
    case four = "4초"
    case six = "6초"
    case eight = "8초"
    case custom = "직접 입력"

    var id: Self { self }

    func seconds(customValue: String) -> Double? {
        switch self {
        case .automatic: return nil
        case .two: return 2
        case .four: return 4
        case .six: return 6
        case .eight: return 8
        case .custom: return Double(customValue.trimmingCharacters(in: .whitespaces))
        }
    }
}

enum Ending: String, Codable, CaseIterable, Identifiable, Sendable {
    case natural = "문장대로"
    case rise = "올리기 ↑"
    case fall = "내리기 ↓"

    var id: Self { self }
}

struct Intonation: Codable, Equatable, Sendable {
    var range = 100.0
    var ending: Ending = .natural
    var pitchShift: Double?
    var syllableShifts: [Int: Double]?
}

enum Delivery: String, Codable, CaseIterable, Identifiable, Sendable {
    case natural = "기본"
    case calm = "차분하게"
    case bright = "밝게"
    case firm = "단호하게"

    var id: Self { self }

    var parameters: (rate: Double, range: Double, pitch: Double, volume: Double, dynamics: Double) {
        switch self {
        case .natural: return (1, 1, 0, 100, 0.7)
        case .calm: return (0.92, 0.78, -0.6, 91, 0.5)
        case .bright: return (1.08, 1.16, 1.5, 104, 0.95)
        case .firm: return (1.03, 0.90, -0.8, 109, 1.15)
        }
    }
}

struct TrackDraft: Identifiable, Codable, Equatable, Sendable {
    var id = UUID()
    var name: String
    var dialogue = ""
    var duration: DurationChoice = .automatic
    var customSeconds = "4"
    var intonation: Intonation?
    var speechRate: Double?
    var delivery: Delivery?

    static func syllables(in dialogue: String) -> [Character] {
        dialogue.precomposedStringWithCanonicalMapping.filter(isSyllable)
    }

    private static func isSyllable(_ character: Character) -> Bool {
        character.unicodeScalars.count == 1 &&
            character.unicodeScalars.first.map { (0xAC00...0xD7A3).contains($0.value) } == true
    }

    mutating func replaceDialogue(with text: String) {
        if let oldShifts = intonation?.syllableShifts, !oldShifts.isEmpty {
            let from = Self.syllables(in: dialogue)
            let to = Self.syllables(in: text)
            // Match retained syllables so a typed insertion does not shift later edits.
            let difference = to.difference(from: from)
            var removals = Set<Int>()
            var insertions = Set<Int>()
            for change in difference {
                switch change {
                case .remove(let index, _, _): removals.insert(index)
                case .insert(let index, _, _): insertions.insert(index)
                }
            }
            intonation?.syllableShifts = Dictionary(uniqueKeysWithValues:
                zip(from.indices.filter { !removals.contains($0) }, to.indices.filter { !insertions.contains($0) })
                    .compactMap { old, new in oldShifts[old].map { (new, $0) } }
            )
        }
        dialogue = text
    }

    var durationLabel: String {
        if duration == .custom, let seconds = duration.seconds(customValue: customSeconds), seconds.isFinite {
            return seconds.formatted() + "초"
        }
        return duration.rawValue
    }

    static let maxCount = 30

    func validated() throws -> DialogueLine {
        let track = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !track.isEmpty else { throw SpeechError.input("파트 이름을 넣어 주세요.") }
        let seconds = duration.seconds(customValue: customSeconds)
        if duration == .custom, !(seconds.map { (0.1...120).contains($0) } ?? false) {
            throw SpeechError.input("“\(track)” 길이는 0.1~120초 사이로 입력해 주세요.")
        }
        let normalized = dialogue.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        let valid = CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters)
        var tokens: [SpeechToken] = []
        var count = 0
        for character in normalized {
            if Self.isSyllable(character) {
                tokens.append(.syllable(String(character)))
                count += 1
            } else if character.unicodeScalars.allSatisfy({ valid.contains($0) }) {
                if character.isNewline || ",，、;:.!?。！？…—".contains(character), case .syllable? = tokens.last {
                    tokens.append(.pause)
                }
            } else {
                throw SpeechError.input("“\(track)”의 ‘\(character)’을 한글 발음으로 적어 주세요.")
            }
        }
        if case .pause? = tokens.last { tokens.removeLast() }
        guard count > 0 else { throw SpeechError.input("“\(track)”에 한글 대사를 입력해 주세요.") }
        guard count <= 100 else {
            throw SpeechError.input("“\(track)”은 한글 100음절까지 입력할 수 있어요. 긴 대사는 파트를 나눠 주세요.")
        }
        if let seconds, seconds < Double(count) * 0.045 {
            throw SpeechError.tooShort(track: track, minimum: ceil(Double(count) * 4.5) / 100)
        }
        let pitch = intonation ?? Intonation()
        let rate = speechRate ?? 1
        guard (50...180).contains(pitch.range), (-12...12).contains(pitch.pitchShift ?? 0),
              (pitch.syllableShifts ?? [:]).allSatisfy({ $0.key >= 0 && $0.key < count && (-12...12).contains($0.value) }),
              (0.65...1.5).contains(rate) else {
            throw SpeechError.input("“\(track)”의 높낮이와 읽는 속도 설정을 확인해 주세요.")
        }
        return DialogueLine(track: track, duration: seconds, text: normalized, tokens: tokens,
                            intonation: pitch, speechRate: rate, delivery: delivery ?? .natural)
    }
}

struct SpeechDocument: Codable, Equatable, Sendable {
    private static let marker = "TetoSpeech/v1:"
    var id = UUID()
    var tracks: [TrackDraft] = [TrackDraft(name: "테토")]

    func validated() throws -> [DialogueLine] {
        guard (1...TrackDraft.maxCount).contains(tracks.count),
              Set(tracks.map(\.id)).count == tracks.count else {
            throw SpeechError.input("파트 구성을 읽지 못했어요.")
        }
        return try tracks.map { try $0.validated() }
    }

    func projectComment() throws -> String {
        Self.marker + (try JSONEncoder().encode(self)).base64EncodedString()
    }

    static func load(_ url: URL) throws -> SpeechDocument {
        let contents = try String(contentsOf: url, encoding: .utf8)
        let prefix = #"(?m)^comment:[ \t]*["']?"# + NSRegularExpression.escapedPattern(for: marker)
        guard let match = contents.range(of: prefix + #"[A-Za-z0-9+/]+={0,2}"#, options: .regularExpression),
              let start = contents[match].range(of: marker)?.upperBound,
              let source = Data(base64Encoded: String(contents[start..<match.upperBound])) else {
            throw SpeechError.input("이 앱으로 저장한 USTX를 열어 주세요. 파일에 편집용 원본 대사가 없어요.")
        }
        let document = try JSONDecoder().decode(SpeechDocument.self, from: source)
        _ = try document.validated()
        return document
    }

    static var example: SpeechDocument {
        SpeechDocument(tracks: [
            TrackDraft(name: "질문", dialogue: "지금 같이 갈 거야?", duration: .four),
            TrackDraft(name: "평서문", dialogue: "지금 같이 갈 거야.", duration: .automatic)
        ])
    }
}

struct DialogueLine: Sendable {
    let track: String
    let duration: Double?
    let text: String
    let tokens: [SpeechToken]
    let intonation: Intonation
    let speechRate: Double
    let delivery: Delivery
}

enum SpeechToken: Sendable {
    case syllable(String)
    case pause
}

struct SpeechNote: Encodable, Sendable {
    let lyric: String
    let start: Double
    let end: Double
    let tone: Int
    let volume: Double
    let curve: [PitchPoint]
}

struct PitchPoint: Encodable, Sendable {
    let milliseconds: Double
    let tenthsOfSemitone: Double
}

struct SpokenLine: Sendable {
    let track: String
    let length: Double
    let notes: [SpeechNote]
}

struct TetoProject: Sendable {
    static let defaultSinger = "重音テト OU用日本語統合ライブラリー"
    let singer: String
    let lines: [SpokenLine]

    var noteCount: Int { lines.reduce(0) { $0 + $1.notes.count } }

    func ustx(title: String, document: SpeechDocument) throws -> String {
        var yaml = [
            "name: \(Self.quote(title))",
            "comment: \(Self.quote(try document.projectComment()))",
            "ustx_version: 0.6",
            "resolution: 480",
            "time_signatures:",
            "- {bar_position: 0, beat_per_bar: 4, beat_unit: 4}",
            "tempos:",
            "- {position: 0, bpm: 120}",
            "tracks:",
        ]
        yaml += [
            "- track_name: 테토 대사",
            "  singer: \(Self.quote(singer))",
            "  phonemizer: OpenUtau.Plugin.Builtin.KOtoJAPhonemizer",
            "  renderer_settings:",
            "    renderer: WORLDLINE-R",
        ]

        yaml.append("voice_parts:")
        var start = 0
        for line in lines {
            yaml += [
                "- name: \(Self.quote(line.track))",
                "  track_no: 0",
                "  position: \(start)",
                "  duration: \(Self.tick(line.length))",
                "  notes:",
            ]
            for note in line.notes {
                yaml += [
                    "  - position: \(Self.tick(note.start))",
                    "    duration: \(max(1, Self.tick(note.end) - Self.tick(note.start)))",
                    "    tone: \(note.tone)",
                    "    lyric: \(Self.quote(note.lyric))",
                    "    pitch:",
                    "      snap_first: false",
                    "      data:",
                ]
                for point in note.curve {
                    yaml.append("      - {x: \(Self.number(point.milliseconds)), y: \(Self.number(point.tenthsOfSemitone)), shape: l}")
                }
                yaml += [
                    "    vibrato: {length: 0}",
                    "    phoneme_expressions:",
                    "    - {index: 0, abbr: vol, value: \(Self.number(note.volume))}",
                ]
            }
            start += Self.tick(line.length) + Self.tick(0.12)
        }
        yaml += ["wave_parts: []", ""]
        return yaml.joined(separator: "\n")
    }

    private static func tick(_ seconds: Double) -> Int { Int((seconds * 960).rounded()) }

    private static func quote(_ value: String) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        let data = try! encoder.encode(value)
        return String(decoding: data, as: UTF8.self)
    }

    private static func number(_ value: Double) -> String {
        String(format: "%.3f", locale: Locale(identifier: "en_US_POSIX"), value)
    }

    static func findSinger() -> (id: String, present: Bool) {
        let manager = FileManager.default
        let root = manager.homeDirectoryForCurrentUser.appendingPathComponent("Library/OpenUtau")
        var roots = [root.appendingPathComponent("Singers"), root.appendingPathComponent("Content/Singers")]
        let preferences = root.appendingPathComponent("prefs.json")
        if let data = try? Data(contentsOf: preferences),
           let prefs = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           let path = prefs.first(where: { $0.key.lowercased() == "additionalsingerpath" })?.value as? String,
           !path.isEmpty {
            roots.append(URL(fileURLWithPath: path))
        }
        var fallback: String?
        for root in roots {
            guard let files = manager.enumerator(at: root, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles]) else {
                continue
            }
            for case let file as URL in files where file.lastPathComponent == "character.yaml" {
                let folder = file.deletingLastPathComponent()
                guard let metadata = try? String(contentsOf: file, encoding: .utf8),
                      metadata.contains("OU用日本語統合ライブラリー") else { continue }
                let id = folder.path == root.path ? "." : String(folder.path.dropFirst(root.path.count + 1))
                if folder.lastPathComponent == defaultSinger { return (id, true) }
                fallback = fallback ?? id
            }
        }
        return (fallback ?? defaultSinger, fallback != nil)
    }
}
