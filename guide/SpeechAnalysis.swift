import Accelerate
import AVFoundation
import Foundation

struct SpeechAnalysis {
    private static let sampleRate = 8_000
    private static let hopSamples = 80
    private static let hop = Double(hopSamples) / Double(sampleRate)
    private static let fftSize = 256
    private static let spectrumWeights: [[Float]] = {
        func hzToMel(_ hz: Double) -> Double { 2595 * log10(1 + hz / 700) }
        func melToHz(_ mel: Double) -> Double { 700 * (pow(10, mel / 2595) - 1) }
        let low = hzToMel(100)
        let high = hzToMel(3_800)
        let edges = (0...15).map { melToHz(low + (high - low) * Double($0) / 15) }
        return (0..<14).map { band in
            (0..<(fftSize / 2)).map { bin in
                let hz = Double(bin * sampleRate) / Double(fftSize)
                if !(edges[band]...edges[band + 2]).contains(hz) { return 0 }
                return Float(min((hz - edges[band]) / (edges[band + 1] - edges[band]),
                                 (edges[band + 2] - hz) / (edges[band + 2] - edges[band + 1])))
            }
        }
    }()
    private static let window = (0..<200).map { Float(0.5 - 0.5 * cos(2 * .pi * Double($0) / 199)) }

    private struct Frame {
        let time: Double
        let spectrum: [Float]
        let rms: Float
        let midi: Double?
    }

    private struct Reference {
        let token: SpeechToken
        let frames: [Frame]
    }

    static func convert(_ lines: [DialogueLine], singer: String, progress: (Int) -> Void = { _ in }) throws -> TetoProject {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("TetoSpeech-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }

        guard let fft = vDSP_create_fftsetup(8, FFTRadix(kFFTRadix2)) else { throw SpeechError.synthesis }
        defer { vDSP_destroy_fftsetup(fft) }
        let audioFile = folder.appendingPathComponent("speech.aiff")
        let pause = Frame(time: 0, spectrum: Array(repeating: 0, count: spectrumWeights.count), rms: 0, midi: nil)
        var cache: [String: [Frame]] = [:]
        var result: [SpokenLine] = []
        for (index, line) in lines.enumerated() {
            progress(index + 1)
            let guide = try trim(analyze(speak(line.text, to: audioFile), fft: fft, trackPitch: true))
            let references = try line.tokens.map { token -> Reference in
                switch token {
                case .pause:
                    return Reference(token: token, frames: Array(repeating: pause, count: 14))
                case .syllable(let lyric):
                    if let frames = cache[lyric] { return Reference(token: token, frames: frames) }
                    let frames = try trim(analyze(speak(lyric, to: audioFile), fft: fft, trackPitch: false))
                    cache[lyric] = frames
                    return Reference(token: token, frames: frames)
                }
            }
            let slots = try align(guide: guide, references: references, text: line.text)
            let startTime = max(0, guide[0].time - hop / 2)
            let naturalLength = guide[guide.count - 1].time + hop / 2 - startTime
            let delivery = line.delivery.parameters
            let outputLength = line.duration ?? naturalLength / (line.speechRate * delivery.rate)
            let factor = outputLength / naturalLength
            let pitches = guide.compactMap(\.midi).sorted()
            guard !pitches.isEmpty, let voicedEnd = guide.last(where: { $0.midi != nil })?.time else {
                throw SpeechError.alignment(line.text)
            }
            let center = pitches[pitches.count / 2]
            let loudness = guide.filter { $0.midi != nil && $0.rms > 0 }.map(\.rms).sorted()
            let referenceLoudness = Double(loudness[loudness.count / 2])
            let width = line.intonation.range / 100 * delivery.range
            let centerPitch = 60 + (line.intonation.pitchShift ?? 0) + delivery.pitch
            let endingSpan = (naturalLength * 0.3).clamped(to: 0.14...0.32)
            let endingStart = voicedEnd - endingSpan
            let endingAnchor = guide.first(where: { $0.time >= endingStart && $0.midi != nil })?.midi ?? center
            func shapedPitch(_ pitch: Double, at time: Double) -> Double {
                let natural = centerPitch + (pitch - center) * width
                guard line.intonation.ending != .natural, time > endingStart else { return natural }
                let anchor = centerPitch + (endingAnchor - center) * width
                let direction = line.intonation.ending == .rise ? 1.0 : -1.0
                let progress = ((time - endingStart) / endingSpan).clamped(to: 0...1)
                let target = anchor + direction * 3 * progress
                let blend = progress * progress * (3 - 2 * progress)
                return natural + (target - natural) * blend
            }
            var syllable = 0
            let notes = zip(slots, references).compactMap { slot, reference -> SpeechNote? in
                guard case .syllable(let lyric) = reference.token else { return nil }
                let offset = line.intonation.syllableShifts?[syllable] ?? 0
                syllable += 1
                let begin = Double(slot.lowerBound) * hop
                let end = Double(slot.upperBound) * hop
                let noteFrames = guide[slot]
                let voiced = noteFrames.compactMap { frame in frame.midi.map { shapedPitch($0, at: frame.time) } }.sorted()
                let fallback = guide[..<slot.lowerBound].last(where: { $0.midi != nil })?.midi
                    ?? guide[slot.upperBound...].first(where: { $0.midi != nil })?.midi
                    ?? pitches[pitches.count / 2]
                let base = offset + (voiced.isEmpty ? shapedPitch(fallback, at: guide[slot.lowerBound].time) : voiced[voiced.count / 2])
                let tone = Int(base.rounded()).clamped(to: 30...92)
                let voicedPoints = noteFrames.compactMap { frame -> PitchPoint? in
                    guard let value = frame.midi else { return nil }
                    let ms = (frame.time - startTime - begin) * factor * 1_000
                    let target = shapedPitch(value, at: frame.time) + offset
                    return PitchPoint(milliseconds: ms, tenthsOfSemitone: ((target - Double(tone)) * 10).clamped(to: -100...100))
                }
                let duration = (end - begin) * factor * 1_000
                let firstY = voicedPoints.first?.tenthsOfSemitone ?? (base - Double(tone)) * 10
                let lastY = voicedPoints.last?.tenthsOfSemitone ?? firstY
                let points = [PitchPoint(milliseconds: 0, tenthsOfSemitone: firstY)]
                    + voicedPoints.filter { $0.milliseconds > 0.1 && $0.milliseconds < duration - 0.1 }
                    + [PitchPoint(milliseconds: duration, tenthsOfSemitone: lastY)]
                let vocalEnergy = noteFrames.filter { $0.midi != nil }.map(\.rms).sorted()
                let level = vocalEnergy.isEmpty ? referenceLoudness : Double(vocalEnergy[vocalEnergy.count / 2])
                let dB = (20 * log10(level / referenceLoudness)).clamped(to: -9...9)
                let volume = (delivery.volume + dB * 1.8 * delivery.dynamics).rounded().clamped(to: 70...130)
                return SpeechNote(lyric: lyric, start: begin * factor, end: end * factor, tone: tone,
                                  volume: volume, curve: simplify(points))
            }
            result.append(SpokenLine(track: line.track, length: outputLength, notes: notes))
        }
        return TetoProject(singer: singer, lines: result)
    }

    private static func simplify(_ points: [PitchPoint]) -> [PitchPoint] {
        // Keep endpoints plus the strongest departures from linear interpolation.
        var knots = [0, points.count - 1]
        while knots.count < 4 {
            var candidate: Int?
            var limit = 3.5 // tenths of a semitone
            for (left, right) in zip(knots, knots.dropFirst()) where right > left + 1 {
                let a = points[left], b = points[right]
                for index in (left + 1)..<right {
                    let p = points[index]
                    let ratio = (p.milliseconds - a.milliseconds) / (b.milliseconds - a.milliseconds)
                    let expected = a.tenthsOfSemitone + ratio * (b.tenthsOfSemitone - a.tenthsOfSemitone)
                    let error = abs(p.tenthsOfSemitone - expected)
                    if error > limit {
                        limit = error
                        candidate = index
                    }
                }
            }
            guard let candidate else { break }
            knots.append(candidate)
            knots.sort()
        }
        return knots.map { points[$0] }
    }

    private static func speak(_ text: String, to url: URL) throws -> [Float] {
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/say")
        process.arguments = ["-v", "Yuna", "-o", url.path, "--", text]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0,
              let file = try? AVAudioFile(forReading: url), file.length > 0,
              let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)) else {
            throw SpeechError.synthesis
        }
        try file.read(into: buffer)
        guard let channel = buffer.floatChannelData?[0] else { throw SpeechError.synthesis }
        let count = Int(buffer.frameLength)
        let ratio = file.processingFormat.sampleRate / Double(sampleRate)
        return (0..<Int(Double(count) / ratio)).map { sample in
            let start = Int(Double(sample) * ratio)
            let end = min(count, max(start + 1, Int(Double(sample + 1) * ratio)))
            var total: Float = 0
            for index in start..<end { total += channel[index] }
            return total / Float(end - start)
        }
    }

    private static func trim(_ frames: [Frame]) throws -> [Frame] {
        let peak = frames.map(\.rms).max() ?? 0
        let threshold = max(0.0025, peak * 0.035)
        guard let first = frames.firstIndex(where: { $0.rms >= threshold }),
              let last = frames.lastIndex(where: { $0.rms >= threshold }) else {
            throw SpeechError.synthesis
        }
        return Array(frames[max(0, first - 1)...min(frames.count - 1, last + 1)])
    }

    private static func analyze(_ samples: [Float], fft: FFTSetup, trackPitch: Bool) -> [Frame] {
        var frames: [Frame] = []
        for mid in stride(from: hopSamples / 2, to: samples.count, by: hopSamples) {
            var real = [Float](repeating: 0, count: fftSize)
            var imaginary = real
            var energy: Float = 0
            for (index, weight) in window.enumerated() {
                let offset = mid - window.count / 2 + index
                if samples.indices.contains(offset) {
                    let value = samples[offset]
                    let previous = offset == 0 ? 0 : samples[offset - 1]
                    real[index] = (value - 0.92 * previous) * weight
                    energy += value * value
                }
            }
            real.withUnsafeMutableBufferPointer { r in
                imaginary.withUnsafeMutableBufferPointer { i in
                    var split = DSPSplitComplex(realp: r.baseAddress!, imagp: i.baseAddress!)
                    vDSP_fft_zip(fft, &split, 1, 8, FFTDirection(FFT_FORWARD))
                }
            }
            var power = [Float](repeating: 0, count: fftSize / 2)
            for bin in power.indices {
                let realPart = real[bin]
                let imaginaryPart = imaginary[bin]
                power[bin] = realPart * realPart + imaginaryPart * imaginaryPart
            }
            var spectrum = spectrumWeights.map { weights -> Float in
                var dot: Float = 0
                vDSP_dotpr(power, 1, weights, 1, &dot, vDSP_Length(power.count))
                return log(max(0.00001, dot))
            }
            let mean = spectrum.reduce(0, +) / Float(spectrum.count)
            spectrum = spectrum.map { ($0 - mean).clamped(to: -5...5) }
            let rms = sqrt(energy / Float(window.count))
            frames.append(Frame(time: Double(mid) / Double(sampleRate), spectrum: spectrum, rms: rms,
                                midi: trackPitch && rms > 0.008 ? fundamental(samples, mid: mid) : nil))
        }
        guard trackPitch, frames.count > 2 else { return frames }
        let raw = frames
        func voicedNeighbors(at index: Int, radius: Int) -> [Double] {
            let left = stride(from: index, through: max(0, index - radius), by: -1)
                .prefix { raw[$0].midi != nil }
            let right = ((index + 1)..<min(index + 1 + radius, raw.count))
                .prefix { raw[$0].midi != nil }
            return (Array(left) + right).compactMap { raw[$0].midi }
        }
        for index in raw.indices {
            let frame = raw[index]
            guard let current = frame.midi else { continue }
            let nearby = voicedNeighbors(at: index, radius: 2).sorted()
            let median = nearby[nearby.count / 2]
            let pitch = abs(current - median) > 7 && nearby.count >= 3 ? median : current
            let stable = nearby.filter { abs($0 - pitch) < 2.5 }
            let smooth = (pitch * 2 + stable.reduce(0, +)) / Double(stable.count + 2)
            frames[index] = Frame(time: frame.time, spectrum: frame.spectrum, rms: frame.rms, midi: smooth)
        }
        return frames
    }

    private static func fundamental(_ samples: [Float], mid: Int) -> Double? {
        let start = mid - 150
        let count = 240
        let upper = 72
        guard start >= 0, start + count + upper <= samples.count else { return nil }

        var values = [Float](repeating: 1, count: upper + 1)
        var sum: Float = 0
        for lag in 1...upper {
            var difference: Float = 0
            for i in start..<(start + count) {
                let delta = samples[i] - samples[i + lag]
                difference += delta * delta
            }
            sum += difference
            if sum > 0 { values[lag] = difference * Float(lag) / sum }
        }
        for lag in 15..<upper where values[lag] < 0.23
            && values[lag] <= values[lag - 1] && values[lag] < values[lag + 1] {
            let left = values[lag - 1], center = values[lag], right = values[lag + 1]
            let denominator = 2 * (left - 2 * center + right)
            let correction = denominator == 0 ? 0 : (left - right) / denominator
            let hz = Double(sampleRate) / Double(Float(lag) + correction)
            return 69 + 12 * log2(hz / 440)
        }
        return nil
    }

    private static func align(guide: [Frame], references: [Reference], text: String) throws -> [Range<Int>] {
        // A monotonic time warp matches the spectral shape of isolated reference syllables
        // to the connected utterance. Explicit punctuation supplies optional quiet spans.
        let frames = references.flatMap(\.frames)
        let n = guide.count, m = frames.count
        guard n >= references.count, m > 1, n > 1 else { throw SpeechError.alignment(text) }
        let guideThreshold = max(0.003, (guide.map(\.rms).max() ?? 0) * 0.045)
        let band = max(22, n / 4)
        var trace = [UInt8](repeating: 0, count: n * m)
        var previous = [Float](repeating: .infinity, count: n)
        for j in 0..<m {
            var row = [Float](repeating: .infinity, count: n)
            let expected = j * (n - 1) / (m - 1)
            for i in max(0, expected - band)...min(n - 1, expected + band) {
                let reference = frames[j], actual = guide[i]
                let quiet = actual.rms < guideThreshold
                let cost: Float
                if reference.rms == 0 {
                    cost = quiet ? 0.15 : 4.8
                } else if quiet {
                    cost = 3.6
                } else {
                    var distance: Float = 0
                    for feature in actual.spectrum.indices {
                        distance += abs(reference.spectrum[feature] - actual.spectrum[feature])
                    }
                    cost = distance / Float(actual.spectrum.count)
                }
                if i == 0 && j == 0 { row[i] = cost; continue }
                let diagonal = i > 0 ? previous[i - 1] : Float.infinity
                let stretch = i > 0 ? row[i - 1] + 0.20 : Float.infinity
                let compress = previous[i] + 0.20
                let best = min(diagonal, stretch, compress)
                row[i] = best + cost + 0.25 * Float(abs(i - expected)) / Float(band)
                trace[j * n + i] = best == diagonal ? 1 : best == stretch ? 2 : 3
            }
            previous = row
        }
        guard previous[n - 1].isFinite else { throw SpeechError.alignment(text) }

        var ranges: [Range<Int>] = []
        var referenceBoundaries: [Int] = []
        var cursor = 0
        for reference in references.dropLast() {
            cursor += reference.frames.count
            referenceBoundaries.append(cursor)
        }
        var projected = [Int](repeating: 0, count: m)
        var i = n - 1, j = m - 1
        while i > 0 || j > 0 {
            projected[j] = i
            switch trace[j * n + i] {
            case 1: i -= 1; j -= 1
            case 2: i -= 1
            case 3: j -= 1
            default: throw SpeechError.alignment(text)
            }
        }
        projected[0] = 0
        let minimum: [Int] = references.map {
            if case .pause = $0.token { return 0 }
            return n >= references.count * 5 ? 5 : 1
        }
        var left = 0
        for index in references.indices {
            let remaining = minimum.dropFirst(index + 1).reduce(0, +)
            let desired = index < referenceBoundaries.count ? projected[referenceBoundaries[index]] : n
            let right = desired.clamped(to: (left + minimum[index])...(n - remaining))
            ranges.append(left..<right)
            left = right
        }
        return ranges
    }
}

private extension Comparable {
    func clamped(to limits: ClosedRange<Self>) -> Self {
        min(limits.upperBound, max(limits.lowerBound, self))
    }
}
