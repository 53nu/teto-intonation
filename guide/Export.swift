import Foundation

@main
struct Export {
    static func main() {
        do {
            let arguments = Array(CommandLine.arguments.dropFirst())
            guard arguments.count == 3, arguments[0] == "--export" else {
                throw SpeechError.input("사용법: TetoGuide --export 입력.json 출력.ustx")
            }
            let input = URL(fileURLWithPath: arguments[1])
            let output = URL(fileURLWithPath: arguments[2])
            let document = try JSONDecoder().decode(SpeechDocument.self, from: Data(contentsOf: input))
            let project = try SpeechAnalysis.convert(document.validated(), singer: TetoProject.findSinger().id)
            let ustx = try project.ustx(title: output.deletingPathExtension().lastPathComponent, document: document)
            try ustx.write(to: output, atomically: true, encoding: .utf8)
        } catch {
            FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
            exit(1)
        }
    }
}
