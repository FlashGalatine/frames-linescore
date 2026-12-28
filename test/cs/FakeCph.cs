// A stand-in for Streamer.bot's CPH, just enough for the two Linescore actions.
// verify-cs.mjs compiles the real action files against this with csc.exe.
using System;
using System.Collections.Generic;
using System.Globalization;

public class FakeCph
{
    public Dictionary<string, object> Globals = new Dictionary<string, object>();
    public Dictionary<string, object> Args = new Dictionary<string, object>();
    public List<string> Broadcasts = new List<string>();
    public int Warns;
    public bool ThrowOnGet;
    public bool ThrowOnNextBroadcast;
    public bool ThrowOnSet;
    public bool ThrowOnRun;
    public bool RejectRun;

    public bool TryGetArg<T>(string key, out T value)
    {
        object v;
        if (Args.TryGetValue(key, out v))
        {
            // Streamer.bot 1.0.7 returns text for an Auto Type Int64 read as a string.
            if (v is long && typeof(T) == typeof(string)) v = Convert.ToString(v, CultureInfo.InvariantCulture);
            value = (T)v;
            return true;
        }
        value = default(T);
        return false;
    }

    public T GetGlobalVar<T>(string key, bool persisted)
    {
        if (ThrowOnGet) throw new InvalidOperationException("forced failure");
        object v;
        // A cast, as a stored number read as a string may well fail in Streamer.bot.
        if (Globals.TryGetValue(key, out v)) return (T)v;
        return default(T);
    }

    public void SetGlobalVar(string key, object value, bool persisted)
    {
        if (ThrowOnSet) throw new InvalidOperationException("forced write failure");
        Globals[key] = Convert.ToString(value, CultureInfo.InvariantCulture);
    }

    public bool RunAction(string name)
    {
        if (name != "Linescore Push") throw new InvalidOperationException("unexpected action: " + name);
        if (ThrowOnRun) throw new InvalidOperationException("forced invocation failure");
        if (RejectRun) return false;
        return new Push.CPHInline().Execute();
    }

    public void WebsocketBroadcastJson(string json)
    {
        if (ThrowOnNextBroadcast) { ThrowOnNextBroadcast = false; throw new InvalidOperationException("forced failure"); }
        Broadcasts.Add(json);
    }
    public void LogInfo(string message) { }
    public void LogWarn(string message) { Warns++; }
}

public static class World
{
    public static FakeCph Cph = new FakeCph();
}

// Streamer.bot gives CPHInline its CPH member; here each namespace's partial class does.
namespace Command { public partial class CPHInline { public FakeCph CPH { get { return World.Cph; } } } }
namespace ProductionCommand { public partial class CPHInline { public FakeCph CPH { get { return World.Cph; } } } }
namespace Push { public partial class CPHInline { public FakeCph CPH { get { return World.Cph; } } } }
