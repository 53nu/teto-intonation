using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using System.Runtime.Loader;
using System.Text;
using System.Text.Json;
using OpenUtau.Core;
using OpenUtau.Core.Format;
using OpenUtau.Core.Render;
using OpenUtau.Core.Ustx;

if (args.Length != 6) return 2;
var library = args[0];
AssemblyLoadContext.Default.Resolving += (context, name) => {
    var path = Path.Combine(library, name.Name + ".dll");
    return File.Exists(path) ? context.LoadFromAssemblyPath(path) : null;
};
try {
    Render(library, args[1], args[2], args[3], args[4], args[5]);
    return 0;
} catch (Exception error) {
    Console.Error.WriteLine(error);
    return 1;
}

[MethodImpl(MethodImplOptions.NoInlining)]
static void Render(string library, string singers, string cache, string input, string output, string optionsPath) {
    const int sampleRate = 44100;
    var data = Path.Combine(Path.GetDirectoryName(input)!, "OpenUtau");
    Directory.CreateDirectory(data);
    Directory.CreateDirectory(cache);
    Directory.CreateSymbolicLink(Path.Combine(data, "Singers"), singers);
    var paths = PathManager.Inst;
    foreach (var (name, value) in new[] { ("DataPath", data), ("CachePath", cache), ("RootPath", library) })
        typeof(PathManager).GetProperty(name)!.SetValue(paths, value);

    NativeLibrary.SetDllImportResolver(typeof(UProject).Assembly, (name, _, _) => {
        var path = Path.Combine(library, "lib" + name + ".dylib");
        return File.Exists(path) ? NativeLibrary.Load(path) : IntPtr.Zero;
    });
    Encoding.RegisterProvider(CodePagesEncodingProvider.Instance);
    var context = new RenderContext();
    SynchronizationContext.SetSynchronizationContext(context);
    DocManager.Inst.PostOnUIThread = callback => context.Post(_ => callback(), null!);
    DocManager.Inst.Initialize(Thread.CurrentThread, TaskScheduler.FromCurrentSynchronizationContext());
    OpenUtau.Api.PhonemizerFactory.Get(typeof(OpenUtau.Plugin.Builtin.KOtoJAPhonemizer));
    OpenUtau.Classic.ToolsManager.Inst.Initialize();
    SingerManager.Inst.SearchAllSingers();

    var project = Ustx.Load(input);
    var part = project.parts.OfType<UVoicePart>().Single();
    var track = project.tracks[part.trackNo];
    if (!track.Singer.Found) throw new InvalidOperationException("테토 일본어 통합 음원을 찾을 수 없어요.");
    var options = JsonSerializer.Deserialize<RenderOptions>(File.ReadAllBytes(optionsPath),
        new JsonSerializerOptions { PropertyNameCaseInsensitive = true })!;
    if (options.Syllables.Length == part.notes.Count) {
        foreach (var (note, syllable) in part.notes.Zip(options.Syllables)) note.lyric = syllable;
    }
    if (options.Pitch.Length > 1) ApplyContour(project, part, options.Pitch);

    DocManager.Inst.ExecuteCmd(new LoadProjectNotification(project));
    project.ValidateFull();
    var deadline = DateTime.UtcNow.AddSeconds(15);
    while (!part.PhonemesUpToDate && DateTime.UtcNow < deadline) {
        context.Drain();
        Thread.Sleep(8);
    }
    context.Drain();
    if (!part.PhonemesUpToDate || part.phonemes.Count == 0 || part.phonemes.Any(phoneme => phoneme.Error))
        throw new InvalidOperationException("음절의 발음을 맞추지 못했어요.");
    Console.WriteLine(string.Join(" | ", part.phonemes.Select(phoneme => phoneme.phoneme)));

    var clips = new List<(int Start, float[] Samples)>();
    foreach (var phrase in RenderPhrase.FromPart(project, track, part)) {
        using var cancel = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var job = track.RendererSettings.Renderer.Render(phrase, new Progress(phrase.phones.Length), 0, cancel, false, null);
        while (!job.IsCompleted) {
            cancel.Token.ThrowIfCancellationRequested();
            context.Drain();
            Thread.Sleep(8);
        }
        var result = job.GetAwaiter().GetResult();
        if (result.samples is not { Length: > 0 }) continue;
        int start = (int)Math.Round((result.positionMs - result.leadingMs) * sampleRate / 1000);
        clips.Add((start, result.samples));
    }
    if (clips.Count == 0) throw new InvalidOperationException("테토 음성을 만들지 못했어요.");
    int offset = -Math.Min(0, clips.Min(clip => clip.Start));
    var wave = new float[clips.Max(clip => offset + clip.Start + clip.Samples.Length)];
    foreach (var (start, samples) in clips)
        for (int i = 0; i < samples.Length; i++) wave[start + offset + i] += samples[i];
    float peak = wave.Max(Math.Abs);
    if (peak < .001f || !float.IsFinite(peak)) throw new InvalidOperationException("렌더 결과를 읽을 수 없어요.");

    using var writer = new BinaryWriter(File.Create(output));
    writer.Write("RIFF"u8);
    writer.Write(36 + wave.Length * 2);
    writer.Write("WAVEfmt "u8);
    writer.Write(16); writer.Write((short)1); writer.Write((short)1);
    writer.Write(sampleRate); writer.Write(sampleRate * 2); writer.Write((short)2); writer.Write((short)16);
    writer.Write("data"u8); writer.Write(wave.Length * 2);
    float gain = Math.Min(1.6f, .88f / peak);
    foreach (var sample in wave) writer.Write((short)(Math.Clamp(sample * gain, -1, 1) * 32767));
}

static void ApplyContour(UProject project, UVoicePart part, double[] contour) {
    var axis = project.timeAxis;
    double Ms(int position) => axis.TickPosToMsPos(part.position + position);
    double firstMs = Ms(part.notes.First().position);
    double length = Math.Max(1, Ms(part.notes.Max(note => note.position + note.duration)) - firstMs);

    foreach (var note in part.notes) {
        double start = Ms(note.position), end = Ms(note.position + note.duration);
        var initial = note.pitch.data;
        // Preserve the guide's points and add the drawn curve's control positions.
        var times = initial.Select(point => point.X).ToList();
        for (int i = 1; i < contour.Length - 1; i++) {
            double time = firstMs + i * length / (contour.Length - 1);
            if (time > start + 1 && time < end - 1 && times.All(existing => Math.Abs(existing - (time - start)) > 0.1))
                times.Add((float)(time - start));
        }
        note.pitch.data = times.Order().Select(time => {
            double normalized = Math.Clamp((start + time - firstMs) / length, 0, 1);
            double index = normalized * (contour.Length - 1);
            int lower = (int)index;
            double shift = contour[lower] + (contour[Math.Min(lower + 1, contour.Length - 1)] - contour[lower]) * (index - lower);
            return new PitchPoint(time, (float)(Interpolate(initial, time) + shift * 10), PitchPointShape.l);
        }).ToList();
    }
}

static float Interpolate(List<PitchPoint> points, float time) {
    if (time <= points[0].X) return points[0].Y;
    for (int i = 1; i < points.Count; i++) {
        var previous = points[i - 1];
        var next = points[i];
        if (time <= next.X)
            return previous.Y + (next.Y - previous.Y) * (time - previous.X) / (next.X - previous.X);
    }
    return points[^1].Y;
}

sealed class RenderContext : SynchronizationContext {
    readonly ConcurrentQueue<Action> pending = new();
    public override void Post(SendOrPostCallback callback, object? state) => pending.Enqueue(() => callback(state));
    public void Drain() {
        while (pending.TryDequeue(out var callback)) callback();
    }
}

record RenderOptions(double[] Pitch, string[] Syllables);
