// These programs are static. The validated recognizer ID travels in a separate environment field.
export const listSpeechScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
foreach ($recognizer in [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()) {
  if ($recognizer.Id -notmatch '^MS-[0-9]+-[0-9]+-DESK$') { continue }
  $name = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($recognizer.Culture.DisplayName))
  [Console]::WriteLine(("AMO_DICTATION{0}locale{0}{1}{0}{2}{0}{3}" -f [char]9,$recognizer.Id,$recognizer.Culture.Name,$name))
}
`;

export const recordSpeechScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$speechLibrary = [System.Speech.Recognition.SpeechRecognitionEngine].Assembly.Location
Add-Type -Language CSharp -ReferencedAssemblies @('System.dll', $speechLibrary) -TypeDefinition @'
using System;
using System.Security;
using System.Speech.Recognition;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public static class AmoOfflineSpeech
{
    private const int Limit = 4096;
    private static readonly object OutputLock = new object();

    private static void Emit(string kind)
    {
        lock (OutputLock)
        {
            Console.WriteLine("AMO_DICTATION\t" + kind);
            Console.Out.Flush();
        }
    }

    private static void EmitText(string kind, string value)
    {
        Emit(kind + "\t" + Convert.ToBase64String(Encoding.UTF8.GetBytes(value ?? "")));
    }

    private static string Code(Exception error, bool choosingDevice)
    {
        if (error is UnauthorizedAccessException || error is SecurityException || error.HResult == unchecked((int)0x80070005)) return "permission";
        return choosingDevice ? "device" : "engine";
    }

    public static void Record(string id)
    {
        RecognizerInfo selected = null;
        if (!Regex.IsMatch(id ?? "", "^MS-[0-9]+-[0-9]+-DESK$", RegexOptions.IgnoreCase)) { Emit("error\tlanguage"); return; }
        foreach (var recognizer in SpeechRecognitionEngine.InstalledRecognizers())
        {
            if (String.Equals(id, recognizer.Id, StringComparison.OrdinalIgnoreCase)) { selected = recognizer; break; }
        }
        if (selected == null) { Emit("error\tlanguage"); return; }
        bool choosingDevice = false;
        try
        {
            using (var engine = new SpeechRecognitionEngine(selected))
            {
                // The background stdin waiter is allowed to outlive a completed recognizer until this short-lived helper exits.
                var receivedCommand = new ManualResetEvent(false);
                var recognized = new ManualResetEvent(false);
                var full = new ManualResetEvent(false);
                var text = new StringBuilder();
                var textLock = new object();
                string command = null;
                Exception recognitionError = null;
                bool noSpaces = selected.Culture.Name.StartsWith("zh-", StringComparison.OrdinalIgnoreCase) || selected.Culture.Name.StartsWith("ja-", StringComparison.OrdinalIgnoreCase);
                engine.LoadGrammar(new DictationGrammar());
                choosingDevice = true;
                engine.SetInputToDefaultAudioDevice();
                choosingDevice = false;

                engine.SpeechRecognized += (sender, result) =>
                {
                    var phrase = result.Result.Text;
                    if (String.IsNullOrWhiteSpace(phrase)) return;
                    lock (textLock)
                    {
                        if (text.Length >= Limit) return;
                        if (text.Length > 0 && !noSpaces) text.Append(' ');
                        int take = Math.Min(phrase.Length, Limit - text.Length);
                        if (take > 0 && Char.IsHighSurrogate(phrase[take - 1])) take--;
                        text.Append(phrase, 0, take);
                        EmitText("partial", text.ToString());
                        if (text.Length >= Limit - 1) full.Set();
                    }
                };
                engine.RecognizeCompleted += (sender, result) =>
                {
                    recognitionError = result.Error;
                    recognized.Set();
                };
                var reader = new Thread(() => { command = Console.ReadLine(); receivedCommand.Set(); });
                reader.IsBackground = true;
                reader.Start();

                engine.RecognizeAsync(RecognizeMode.Multiple);
                Emit("ready");
                int signal = WaitHandle.WaitAny(new WaitHandle[] { receivedCommand, recognized, full });
                if (signal == 0 && command != "stop")
                {
                    engine.RecognizeAsyncCancel();
                    recognized.WaitOne(2000);
                    return;
                }
                if (signal != 1)
                {
                    engine.RecognizeAsyncStop();
                    if (!recognized.WaitOne(4000))
                    {
                        engine.RecognizeAsyncCancel();
                        recognized.WaitOne(1500);
                    }
                }
                if (recognitionError != null) Emit("error\t" + Code(recognitionError, false));
                else
                {
                    lock (textLock) EmitText("final", text.ToString());
                }
            }
        }
        catch (Exception error)
        {
            Emit("error\t" + Code(error, choosingDevice));
        }
    }
}
'@
[AmoOfflineSpeech]::Record($env:AMO_DICTATION_RECOGNIZER)
`;
