using System;
using System.Text;
using System.Globalization;
using System.Collections.Generic;

public class CPHInline
{
    const int UndoMax = 20;
    const long ChatGuardMs = 30000;

    static readonly string[] Known = {
        "t1win", "t2win", "undo", "t1", "t2", "t1+", "t1-", "t2+", "t2-", "next",
        "t1name", "t2name", "innings", "worth", "free", "extra",
        "ball", "strike", "out", "title", "collabel", "extralabel", "totallabel",
        "preset", "reset", "hide", "show", "setmany",
    };
    static readonly string[] LabelKeys = { "ball", "strike", "out" };
    static readonly string[] LabelNames = { "Ball", "Strike", "Out" };

    public bool Execute()
    {
        string rid = null, message = null;
        bool saved = false;
        try
        {
            rid = Arg("rid", null);
            if (Arg("__source", "") == "CommandCooldown")
            {
                message = "Ignored Command Cooldown. Use Command Triggered.";
                CPH.LogWarn("[Linescore Command] " + message);
                return false;
            }

            saved = ProcessCommand(ref message);
            if (!saved) return false;
            if (CPH.RunAction("Linescore Push")) return true;
            message = SavedWithoutPush;
            ReportError(message);
            return false;
        }
        catch (Exception ex)
        {
            message = saved ? SavedWithoutPush : "Command failed. Check the board before trying again.";
            ReportError(message, ex);
            return false;
        }
        finally
        {
            // ok means Apply succeeded, even if the subsequent Push failed. Never
            // tell an operator to repeat a saved score or send a second receipt.
            if (!string.IsNullOrEmpty(rid))
                Notify("{\"type\":\"linescore:ack\",\"rid\":" + JsonStr(rid) +
                    ",\"ok\":" + (saved ? "true" : "false") + ",\"message\":" + JsonStr(message) + "}");
        }
    }

    const string SavedWithoutPush = "Saved, but Linescore Push failed. Refresh the board without repeating the command.";

    void ReportError(string message, Exception ex = null)
    {
        CPH.LogWarn("[Linescore Command] " + message + (ex == null ? "" : " " + ex));
        Notify("{\"type\":\"linescore:error\",\"message\":" + JsonStr(message) + "}");
    }

    void Notify(string json)
    {
        try { CPH.WebsocketBroadcastJson(json); }
        catch (Exception ex) { CPH.LogWarn("[Linescore Command] Could not send notification: " + ex); }
    }

    bool ProcessCommand(ref string warning)
    {
        // 1) Token: prefer the `command` arg (chat match or Stream Deck), strip a
        //    leading prefix like '!', and take just the first word.
        string cmdArg = (Arg("command", "") ?? "").Trim();
        while (cmdArg.Length > 0 && !char.IsLetterOrDigit(cmdArg[0])) cmdArg = cmdArg.Substring(1);
        int sp = cmdArg.IndexOf(' ');
        string token = (sp >= 0 ? cmdArg.Substring(0, sp) : cmdArg).ToLowerInvariant();

        // 2) Value: explicit `value` arg wins (Stream Deck); else chat `rawInput`; else
        //    any remainder of the command text.
        string cmdRest = sp >= 0 ? cmdArg.Substring(sp + 1).Trim() : "";
        string value = (Arg("value", null) ?? Arg("rawInput", null) ?? cmdRest ?? "").Trim();

        // 3) Dispatch style: if the token isn't a known command but the first input word
        //    is, treat input0 as the token and the rest of rawInput as the value.
        if (Array.IndexOf(Known, token) < 0)
        {
            string in0 = (Arg("input0", "") ?? "").Trim().ToLowerInvariant();
            if (Array.IndexOf(Known, in0) >= 0)
            {
                token = in0;
                string ri = (Arg("rawInput", "") ?? "").Trim();
                int s2 = ri.IndexOf(' ');
                value = (s2 >= 0 ? ri.Substring(s2 + 1) : "").Trim();
            }
        }

        CPH.LogInfo("[Linescore Command] token='" + token + "' value='" + value + "'");

        Derived before = Derive();
        if (!Apply(token, value, before, ref warning))
        {
            warning = warning ?? "not a command this can do now";
            CPH.LogWarn("[Linescore Command] ignored: '" + token + " " + value + "' — " + warning);
            return false;
        }
        if (!before.TiedAtCap && Derive().TiedAtCap)
            warning = "Still tied at the " + MaxColumns + "-column cap. The result is a draw.";
        if (warning != null) CPH.LogWarn("[Linescore Command] " + warning);
        return true;
    }

    // Returns false when the command is rejected and nothing changed. `warning` carries
    // the reason, or a caution on a command that still applied.
    bool Apply(string token, string value, Derived d, ref string warning)
    {
        if (token == "t1win" || token == "t2win") return Win(token[1] == '1' ? 0 : 1, d, ref warning);

        if (token == "t1+" || token == "t1-" || token == "t2+" || token == "t2-")
        {
            if (d.Live < 0) { warning = "there's no live inning"; return false; }
            int t = token[1] == '1' ? 0 : 1;
            int? current = d.Cell(t, d.Live);
            if (token[2] == '-' && !current.HasValue) { warning = "nothing to take away"; return false; }
            int next = Clamp(current.GetValueOrDefault() + (token[2] == '+' ? 1 : -1), 0, CellMax);
            EditCell(d, t, d.Live, next);
            return true;
        }

        if (token == "t1" || token == "t2") return Direct(d, token[1] == '1' ? 0 : 1, value, ref warning);

        int label = Array.IndexOf(LabelKeys, token);
        if (label >= 0) return Label(LabelKeys[label], value, ref warning);

        switch (token)
        {
            case "undo": return Undo(ref warning);
            case "next":
            {
                if (d.Fixed) { warning = "`next` is for free entry: fixed points move on by themselves"; return false; }
                if (d.Live < 0) { warning = "there's no live inning"; return false; }
                if (Refused("next")) { warning = GuardWarning("next"); return false; }
                Stamp("next");
                string snap = Snapshot();
                if (!d.Cell(0, d.Live).HasValue) SetCell(0, d.Live, 0);
                if (!d.Cell(1, d.Live).HasValue) SetCell(1, d.Live, 0);
                Set("ls.live", Num(d.Live + 1));
                KeepUndo(snap);
                return true;
            }
            case "t1name": case "t2name": case "title":
            case "collabel": case "extralabel": case "totallabel":
                SetText("ls." + token, value, ref warning);
                return true;
            case "innings":
            {
                int n;
                if (!TryInt(value, out n)) { warning = "innings needs a number"; return false; }
                int innings = Clamp(n, 1, MaxColumns);
                Set("ls.innings", Num(innings));
                KeepPosition(d, innings < d.Innings);
                if (d.Fixed && innings > d.Worth.Length)
                    warning = "innings past the end of the points list take the extra's points (" + d.ExtraWorth + ")";
                return true;
            }
            case "worth": return Worth(value, ref warning);
            case "free":
            {
                if (!d.Fixed) return true;
                string snap = Snapshot();
                Set("ls.live", Num(d.Live < 0 ? d.Shown : d.Live));
                Set("ls.mode", "free");
                KeepUndo(snap);
                return true;
            }
            case "extra":
            {
                string v = value.ToLowerInvariant();
                if (v != "on" && v != "off") { warning = "extra takes on or off"; return false; }
                Set("ls.extra", v);
                return true;
            }
            case "preset":
            {
                string which = value.ToLowerInvariant();
                if (which != "sfl" && which != "baseball") { warning = "presets are sfl and baseball"; return false; }
                string snap = Snapshot(preset: true);
                ApplyPreset(which == "sfl");
                KeepUndo(snap);
                return true;
            }
            case "reset":
            {
                string snap = Snapshot();
                ClearScores();
                ResetLabelValues();
                KeepUndo(snap);
                return true;
            }
            case "hide": Set("ls.hidden", "1"); return true;
            case "show": Set("ls.hidden", "0"); return true;
            case "setmany": return SetMany(ref warning);
            default:
                warning = "unknown command";
                return false;
        }
    }

    bool Win(int winner, Derived d, ref string warning)
    {
        if (!d.Fixed) { warning = "winner commands need fixed points (`worth` or `preset sfl`)"; return false; }
        if (d.Live < 0) { warning = "the match is over"; return false; }

        if (Refused("win")) { warning = GuardWarning("win"); return false; }
        Stamp("win");

        string snap = Snapshot();
        SetCell(winner, d.Live, ColumnWorth(d, d.Live));
        SetCell(1 - winner, d.Live, 0);
        KeepUndo(snap);
        return true;
    }

    // Only chat commands carry a commandId. Panel, Stream Deck and hotkey
    // presses neither consume nor extend the chat repeat window.
    bool IsChat() { return !string.IsNullOrWhiteSpace(Arg("commandId", "")); }

    bool Refused(string key)
    {
        if (!IsChat() || Var("ls.last" + key + "from", "") == "panel") return false;
        long last;
        if (!long.TryParse(Var("ls.last" + key, ""), NumberStyles.None, CultureInfo.InvariantCulture, out last)) return false;
        long since = Now() - last;
        return since >= 0 && since < ChatGuardMs;
    }

    void Stamp(string key)
    {
        if (!IsChat()) return;
        Set("ls.last" + key, Now().ToString(CultureInfo.InvariantCulture));
        Set("ls.last" + key + "from", "chat");
    }

    void ClearGuard(string key)
    {
        Set("ls.last" + key, "");
        Set("ls.last" + key + "from", "");
    }

    static string GuardWarning(string key)
    {
        return "another " + key + " landed under " + (ChatGuardMs / 1000) + " seconds ago, so this looks like a repeat";
    }

    long Now()
    {
#if FRAMES_TEST_CLOCK
        long now;
        if (long.TryParse(Arg("_now", null) ?? "", NumberStyles.None, CultureInfo.InvariantCulture, out now)) return now;
#endif
        return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
    }

    // `t1 3 20` sets team 1's inning 3 to 20; `t1 3 -` clears it.
    bool Direct(Derived d, int team, string value, ref string warning)
    {
        string[] parts = value.Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
        int n, v = 0;
        if (parts.Length != 2 || !TryInt(parts[0], out n) || n < 1 || n > MaxColumns || (parts[1] != "-" && !TryInt(parts[1], out v)))
        {
            warning = "expected an inning from 1 to " + MaxColumns + " and a number or -";
            return false;
        }
        EditCell(d, team, n - 1, parts[1] == "-" ? (int?)null : Clamp(v, 0, CellMax));
        return true;
    }

    void EditCell(Derived d, int team, int i, int? value)
    {
        string snap = Snapshot();
        SetCell(team, i, value);
        KeepPosition(d, !value.HasValue);
        KeepUndo(snap);
    }

    // A shorter grid can reopen an extra inning. Save its position with the
    // correction. On expansion keep the prior position, even on an old save
    // whose stored cursor was already beyond the last recorded inning.
    void KeepPosition(Derived before, bool mayShrink)
    {
        if (before.Fixed) return;
        int position = mayShrink ? Derive().Advanced : before.Advanced;
        if (Var("ls.live", "0") != Num(position)) Set("ls.live", Num(position));
    }

    bool Label(string key, string value, ref string warning)
    {
        string lower = value.ToLowerInvariant();
        int n;
        if (lower == "on" || lower == "off") Set("ls." + key + ".on", lower == "on" ? "1" : "0");
        else if (lower.Length > 5 && lower.StartsWith("name", StringComparison.Ordinal) && char.IsWhiteSpace(lower[4]))
            SetText("ls." + key + ".name", value.Substring(5).Trim(), ref warning);
        else if (TryInt(value, out n)) Set("ls." + key + ".value", Num(Clamp(n, 0, CellMax)));
        else { warning = "expected a number, on, off, or name <text>"; return false; }
        return true;
    }

    bool Undo(ref string warning)
    {
        List<string> lines = UndoLines();
        if (lines.Count == 0) { warning = "nothing to undo"; return false; }
        if (Refused("undo")) { warning = GuardWarning("undo"); return false; }
        string[] snap = lines[lines.Count - 1].Split('|');
        lines.RemoveAt(lines.Count - 1);
        // The old three-field lines have neither a tag nor escaping.
        int start = snap.Length == 3 ? 0 : 1;
        for (int i = start; i < snap.Length; i++)
            Set(UndoFields[i - start, 0], start == 0 ? snap[i] : UnescapeUndo(snap[i]));
        Set("ls.undo", string.Join("\n", lines.ToArray()));
        ClearGuard("win"); // the correction comes straight after
        ClearGuard("next");
        Stamp("undo");
        return true;
    }

    // `worth 10 10 20 x5`: fixed points, the x marking the extra's. The list also sets
    // the innings count, because the two only make sense together.
    bool Worth(string value, ref string warning)
    {
        string[] parts = value.Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
        var list = new List<string>();
        int extra = -1;
        foreach (string p in parts)
        {
            bool isExtra = p.StartsWith("x", StringComparison.OrdinalIgnoreCase);
            int n;
            if (!TryInt(isExtra ? p.Substring(1) : p, out n)) { warning = "expected numbers, like 10 10 20 x5"; return false; }
            if (isExtra) extra = Clamp(n, 0, CellMax); else list.Add(Num(Clamp(n, 0, CellMax)));
        }
        if (list.Count == 0 || list.Count > MaxColumns) { warning = "expected 1 to " + MaxColumns + " numbers"; return false; }
        Set("ls.mode", "fixed");
        Set("ls.worth", string.Join(",", list.ToArray()));
        Set("ls.innings", Num(list.Count));
        if (extra >= 0) Set("ls.extraworth", Num(extra));
        return true;
    }

    // Count Unicode code points like the JS iterator. Never cut a surrogate pair in half.
    void SetText(string key, string value, ref string warning)
    {
        int limit = key == "ls.title" ? 80 : (key == "ls.t1name" || key == "ls.t2name") ? 64 : 24;
        int end = 0;
        for (int count = 0; count < limit && end < value.Length; count++)
            end += char.IsSurrogatePair(value, end) ? 2 : 1;
        if (end < value.Length)
        {
            value = value.Substring(0, end);
            if (warning != null) warning += " ";
            warning += key.Substring(3) + " shortened to " + limit + " characters.";
        }
        Set(key, value);
    }

    // One Set click in the panel: every present field in ONE DoAction, because two
    // DoActions to one action within a few ms bleed their arguments together.
    bool SetMany(ref string warning)
    {
        string[,] fields = {
            { "t1name", "ls.t1name" }, { "t2name", "ls.t2name" }, { "title", "ls.title" },
            { "collabel", "ls.collabel" }, { "extralabel", "ls.extralabel" }, { "totallabel", "ls.totallabel" },
            { "ballname", "ls.ball.name" }, { "strikename", "ls.strike.name" }, { "outname", "ls.out.name" },
        };
        bool any = false;
        for (int i = 0; i < fields.GetLength(0); i++)
        {
            string v = Arg(fields[i, 0], null);
            if (v != null) { SetText(fields[i, 1], v.Trim(), ref warning); any = true; }
        }
        if (!any) warning = "setmany got no fields";
        return any;
    }

    void ApplyPreset(bool sfl)
    {
        Set("ls.mode", sfl ? "fixed" : "free");
        Set("ls.innings", sfl ? "3" : "9");
        Set("ls.worth", sfl ? "10,10,20" : "");
        Set("ls.extraworth", "5");
        Set("ls.extra", "on");
        Set("ls.collabel", sfl ? "SET" : "");
        Set("ls.extralabel", sfl ? "EXTRA" : "");
        Set("ls.totallabel", sfl ? "TOTAL" : "R");
        Set("ls.title", sfl ? "TEAM BATTLE" : "");
        Set("ls.hidden", "0"); // setting up a format means the board is wanted, even if last night ended on hide
        for (int i = 0; i < LabelKeys.Length; i++)
        {
            Set("ls." + LabelKeys[i] + ".on", sfl ? "0" : "1");
            Set("ls." + LabelKeys[i] + ".name", LabelNames[i]);
        }
        ResetLabelValues();
        ClearScores();
    }

    void ClearScores()
    {
        Set("ls.t1scores", "");
        Set("ls.t2scores", "");
        Set("ls.live", "0");
        ClearGuard("win");
        ClearGuard("undo");
        ClearGuard("next");
    }

    void ResetLabelValues()
    {
        foreach (string key in LabelKeys) Set("ls." + key + ".value", "0");
    }

    // Persist in this order. Legacy snapshots restore the first three fields, score
    // snapshots the first seven. Only a preset also replaces the format and visibility.
    const int ScoreFields = 7;
    static readonly string[,] UndoFields = {
        { "ls.t1scores", "" }, { "ls.t2scores", "" }, { "ls.live", "0" },
        { "ls.mode", "free" }, { "ls.ball.value", "0" }, { "ls.strike.value", "0" }, { "ls.out.value", "0" },
        { "ls.innings", "9" }, { "ls.worth", "" }, { "ls.extraworth", "5" }, { "ls.extra", "on" },
        { "ls.collabel", "" }, { "ls.extralabel", "" }, { "ls.totallabel", "R" }, { "ls.title", "" }, { "ls.hidden", "0" },
        { "ls.ball.on", "1" }, { "ls.ball.name", "Ball" }, { "ls.strike.on", "1" }, { "ls.strike.name", "Strike" },
        { "ls.out.on", "1" }, { "ls.out.name", "Out" },
    };

    // A title or label can contain either separator, or literal escape sequences.
    static string EscapeUndo(string s)
    {
        return s.Replace("%", "%25").Replace("|", "%7C").Replace("\r", "%0D").Replace("\n", "%0A");
    }

    static string UnescapeUndo(string s)
    {
        return s.Replace("%0A", "\n").Replace("%0D", "\r").Replace("%7C", "|").Replace("%25", "%");
    }

    string Snapshot(bool preset = false)
    {
        int count = preset ? UndoFields.GetLength(0) : ScoreFields;
        var fields = new string[count + 1];
        fields[0] = preset ? "preset" : "score";
        for (int i = 0; i < count; i++)
            fields[i + 1] = EscapeUndo(Var(UndoFields[i, 0], UndoFields[i, 1]));
        return string.Join("|", fields);
    }

    // Remember the state from before a scoring change, if the change altered anything.
    void KeepUndo(string snap)
    {
        if (Snapshot(snap.StartsWith("preset|", StringComparison.Ordinal)) == snap) return;
        List<string> lines = UndoLines();
        lines.Add(snap);
        if (lines.Count > UndoMax) lines.RemoveRange(0, lines.Count - UndoMax);
        Set("ls.undo", string.Join("\n", lines.ToArray()));
    }

    List<string> UndoLines()
    {
        var lines = new List<string>();
        foreach (string line in Var("ls.undo", "").Split('\n'))
        {
            string[] fields = line.Split('|');
            int expected = 3;
            if (fields[0] == "score") expected = ScoreFields + 1;
            else if (fields[0] == "preset") expected = UndoFields.GetLength(0) + 1;
            if (fields.Length == expected) lines.Add(line);
        }
        return lines;
    }

    void SetCell(int team, int i, int? v)
    {
        string key = team == 0 ? "ls.t1scores" : "ls.t2scores";
        int?[] cur = ParseScores(Var(key, ""));
        var cells = new int?[Math.Max(cur.Length, i + 1)];
        Array.Copy(cur, cells, cur.Length);
        cells[i] = v;
        int end = cells.Length;
        while (end > 0 && !cells[end - 1].HasValue) end--;
        var sb = new StringBuilder();
        for (int c = 0; c < end; c++)
        {
            if (c > 0) sb.Append(',');
            if (cells[c].HasValue) sb.Append(Num(cells[c].Value));
        }
        Set(key, sb.ToString());
    }

    void Set(string key, string value) { CPH.SetGlobalVar(key, value, true); }
    string Arg(string key, string dflt) { string a; return CPH.TryGetArg(key, out a) ? a : dflt; }
    static string Num(int n) { return n.ToString(CultureInfo.InvariantCulture); }

    // @rules
}
