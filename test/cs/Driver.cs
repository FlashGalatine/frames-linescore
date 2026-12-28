// Reads tab-separated commands on stdin, runs the real actions, prints the results.
// Every text field is base64 UTF-8, so tabs, newlines and emoji survive the pipe.
//   RESET                     a new, empty world
//   SEED  key  value          sets a global variable
//   SEEDINT key value         sets a global variable to a number, not a string
//   THROW 1|0                 makes GetGlobalVar throw (or stop throwing)
//   FAILBROADCAST             makes the next broadcast throw
//   FAILSET / FAILRUN         makes a write / RunAction throw
//   NORUN                     makes RunAction return false without starting Push
//   PUSH                      runs Linescore Push
//   RUN   name:value[:i64] ... runs Linescore Command with string or Int64 args
// After PUSH and RUN: P  <Execute result>  <warn count>  <board>  <hidden state>  [broadcast ...]
// The last fields contain ONLY messages from the action under test, in order.
using System;
using System.Collections.Generic;
using System.Text;

public static class Driver
{
    static string Unb64(string s) { return Encoding.UTF8.GetString(Convert.FromBase64String(s)); }
    static string B64(string s) { return Convert.ToBase64String(Encoding.UTF8.GetBytes(s ?? "")); }

    static string HiddenState(FakeCph cph)
    {
        var fields = new List<string>();
        foreach (var pair in cph.Globals)
            if (pair.Key == "ls.undo" || pair.Key.StartsWith("ls.last", StringComparison.Ordinal))
                fields.Add(B64(pair.Key) + ":" + B64(Convert.ToString(pair.Value)));
        return string.Join(",", fields.ToArray());
    }

    static void Execute(FakeCph cph, bool command)
    {
        cph.Warns = 0;
        cph.Broadcasts.Clear();
        bool ok = !command ? new Push.CPHInline().Execute()
            : cph.Args.Remove("_productionClock") ? new ProductionCommand.CPHInline().Execute()
            : new Command.CPHInline().Execute();
        int warns = cph.Warns;
        string hidden = HiddenState(cph);
        string[] messages = cph.Broadcasts.ToArray();

        // Take an independent snapshot even on refusal. Never count this Push as Command's.
        if (command)
        {
            cph.Broadcasts.Clear();
            if (!new Push.CPHInline().Execute()) throw new InvalidOperationException("board readback failed");
        }
        if (cph.Broadcasts.Count != 1) throw new InvalidOperationException("expected one Push broadcast");
        var fields = new List<string> { "P", ok.ToString(), warns.ToString(), B64(cph.Broadcasts[0]), hidden };
        foreach (string json in messages) fields.Add(B64(json));
        Console.WriteLine(string.Join("\t", fields.ToArray()));
    }

    public static int Main()
    {
        Console.InputEncoding = new UTF8Encoding(false);
        Console.OutputEncoding = new UTF8Encoding(false);
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            string[] f = line.Split('\t');
            FakeCph cph = World.Cph;
            switch (f[0])
            {
                case "RESET": World.Cph = new FakeCph(); break;
                case "SEED": cph.Globals[Unb64(f[1])] = Unb64(f[2]); break;
                case "SEEDINT": cph.Globals[Unb64(f[1])] = int.Parse(Unb64(f[2])); break;
                case "THROW": cph.ThrowOnGet = f[1] == "1"; break;
                case "FAILBROADCAST": cph.ThrowOnNextBroadcast = true; break;
                case "FAILSET": cph.ThrowOnSet = true; break;
                case "FAILRUN": cph.ThrowOnRun = true; break;
                case "NORUN": cph.RejectRun = true; break;
                case "PUSH": Execute(cph, false); break;
                case "RUN":
                {
                    cph.Args.Clear();
                    for (int i = 1; i < f.Length; i++)
                    {
                        string[] kv = f[i].Split(':');
                        string value = Unb64(kv[1]);
                        cph.Args[Unb64(kv[0])] = kv.Length == 3 && kv[2] == "i64"
                            ? (object)long.Parse(value, System.Globalization.CultureInfo.InvariantCulture) : value;
                    }
                    Execute(cph, true);
                    break;
                }
                default: throw new InvalidOperationException("bad driver line: " + f[0]);
            }
        }
        return 0;
    }
}
