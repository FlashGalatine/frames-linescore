    // ── Shared rules (actions/src/rules.cs): both actions carry an identical copy, ──
    // ── because Streamer.bot actions can't share code. Edit there, not here.       ──
    const int MaxColumns = 12;
    const int CellMax = 99;

    class Derived
    {
        public int Innings;
        public bool Fixed;
        public int[] Worth;
        public int ExtraWorth;
        public bool ExtraOn;
        public int?[][] Cells = new int?[2][];
        public int[] Totals = new int[2];
        public int Shown;
        public bool Over;
        public int Lead = -1;   // -1 = nobody leads
        public int Live = -1;   // -1 = no live column
        public bool TiedAtCap;

        public int? Cell(int team, int i) { int?[] c = Cells[team]; return i < c.Length ? c[i] : (int?)null; }
        // In free entry only Next closes a column, even if both scores are present.
        public int Advanced;
        public bool Done(int i) { return Fixed ? Cell(0, i).HasValue && Cell(1, i).HasValue : i < Advanced; }
    }

    // Everything a theme or a command needs to know, worked out from the stored state.
    Derived Derive()
    {
        var d = new Derived();
        int n;
        d.Innings = Clamp(TryInt(Var("ls.innings", "9"), out n) ? n : 9, 1, MaxColumns);
        d.Fixed = Var("ls.mode", "free") == "fixed";
        d.Worth = ParseWorth(Var("ls.worth", ""));
        d.ExtraWorth = TryInt(Var("ls.extraworth", "5"), out n) ? Clamp(n, 0, CellMax) : 5;
        d.ExtraOn = Var("ls.extra", "on") != "off";
        d.Cells[0] = ParseScores(Var("ls.t1scores", ""));
        d.Cells[1] = ParseScores(Var("ls.t2scores", ""));
        for (int t = 0; t < 2; t++)
            foreach (int? v in d.Cells[t]) d.Totals[t] += v.GetValueOrDefault();

        int highest = -1;
        for (int i = 0; i < MaxColumns; i++)
            if (d.Cell(0, i).HasValue || d.Cell(1, i).HasValue) highest = i;
        d.Shown = Math.Max(d.Innings, highest + 1);
        if (!d.Fixed && TryInt(Var("ls.live", "0"), out n) && n >= 0 && n <= MaxColumns)
            d.Advanced = Math.Min(n, d.Shown);

        int firstOpen = 0;
        while (firstOpen < d.Shown && d.Done(firstOpen)) firstOpen++;
        if (firstOpen == d.Shown && d.Totals[0] == d.Totals[1] && d.ExtraOn && d.Shown < MaxColumns) d.Shown++;
        d.Over = firstOpen == d.Shown;
        if (!d.Over) d.Live = firstOpen;
        d.Lead = d.Totals[0] > d.Totals[1] ? 0 : d.Totals[1] > d.Totals[0] ? 1 : -1;
        d.TiedAtCap = d.Over && d.Totals[0] == d.Totals[1] && d.ExtraOn && d.Shown == MaxColumns;
        return d;
    }

    // What a column is worth in fixed mode: its listed points, else the extra's.
    static int ColumnWorth(Derived d, int i)
    {
        return i < d.Innings && i < d.Worth.Length ? d.Worth[i] : d.ExtraWorth;
    }

    static int?[] ParseScores(string csv)
    {
        string[] parts = (csv ?? "").Split(',');
        var cells = new int?[Math.Min(parts.Length, MaxColumns)];
        for (int i = 0; i < cells.Length; i++)
        {
            int n;
            if (TryInt(parts[i], out n)) cells[i] = Clamp(n, 0, CellMax);
        }
        return cells;
    }

    static int[] ParseWorth(string csv)
    {
        string t = (csv ?? "").Trim();
        if (t.Length == 0) return new int[0];
        string[] parts = t.Split(',');
        var list = new int[parts.Length];
        for (int i = 0; i < parts.Length; i++)
        {
            int n;
            list[i] = TryInt(parts[i], out n) ? Clamp(n, 0, CellMax) : 0;
        }
        return list;
    }

    // GetGlobalVar returns null when unset: fall back to the default, but keep an
    // explicitly-set empty string. A variable hand-edited to a non-string must not stop the
    // board, so a failed read tries it as an object, then falls back too.
    string Var(string key, string dflt)
    {
        try
        {
            var v = CPH.GetGlobalVar<string>(key, true);
            return v == null ? dflt : v;
        }
        catch (Exception)
        {
            try
            {
                var o = CPH.GetGlobalVar<object>(key, true);
                return o == null ? dflt : Convert.ToString(o, CultureInfo.InvariantCulture);
            }
            catch (Exception) { return dflt; }
        }
    }

    static bool TryInt(string s, out int n)
    {
        return int.TryParse((s ?? "").Trim(), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out n);
    }

    static int Clamp(int v, int lo, int hi) { return Math.Min(hi, Math.Max(lo, v)); }
    // Minimal, correct JSON string encoder (escapes quotes, backslashes, controls).
    static string JsonStr(string s)
    {
        if (s == null) return "\"\"";
        var sb = new StringBuilder(s.Length + 2);
        sb.Append('"');
        foreach (char c in s)
        {
            switch (c)
            {
                case '"':  sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                    else sb.Append(c);
                    break;
            }
        }
        sb.Append('"');
        return sb.ToString();
    }

    // ── End of shared rules ──
