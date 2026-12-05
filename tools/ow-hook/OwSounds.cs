using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Text;

// Надстройка к DataTool (DOTNET_STARTUP_HOOKS), собирается и запускается из tools/ow-sounds.mjs.
// После штатного запуска DataTool (list-heroes) проходит по героям: способности (loadout), игровые скрипты
// (statescript graphs) оружия и умений и звуковые группы (.02C), на которые эти скрипты ссылаются.
// Пишет HOOK_OUT (JSON по героям) и HOOK_OUT.refs.json (эффект/сущность → звуковые группы).
internal class StartupHook {
    static Assembly DT, TL;
    static MethodInfo GetInst, GetString, GetFileName, TypeOf;
    static Type ComboInfoT; static MethodInfo ComboFindGraph, ComboFindGuid;
    static Type NodeBase; static bool NodeOnly; static MethodInfo OpenSTU;
    static Dictionary<ulong, List<ulong>> RefSounds = new Dictionary<ulong, List<ulong>>();
    const BindingFlags ALL = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance;

    public static void Initialize() {
        var outp = Environment.GetEnvironmentVariable("HOOK_OUT");
        var sb = new StringBuilder();
        var log = new StringBuilder();
        try {
            DT = Assembly.Load("DataTool"); TL = Assembly.Load("TankLib");
            var prog = DT.GetType("DataTool.Program");
            prog.GetMethod("Main", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic).Invoke(null, null);
            NodeBase = TL.GetType("TankLib.STU.Types.STUStatescriptBase");
            GetInst = DT.GetType("DataTool.Helper.STUHelper").GetMethod("GetInstance");
            OpenSTU = DT.GetType("DataTool.Helper.STUHelper").GetMethod("OpenSTUSafe");
            var io = DT.GetType("DataTool.Helper.IO");
            GetString = io.GetMethod("GetString", new[] { typeof(ulong) });
            GetFileName = io.GetMethod("GetFileName", new[] { typeof(ulong) });
            TypeOf = TL.GetType("TankLib.teResourceGUID").GetMethod("Type", BindingFlags.Static | BindingFlags.Public);
            var combo = DT.GetType("DataTool.FindLogic.Combo");
            ComboInfoT = DT.GetType("DataTool.FindLogic.Combo+ComboInfo");
            foreach (var m in combo.GetMethods(BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic))
                if (m.Name == "Find" && m.GetParameters()[1].ParameterType.Name == "STUStatescriptGraphWithOverrides") ComboFindGraph = m;
                else if (m.Name == "Find" && m.GetParameters()[1].ParameterType == typeof(ulong)) ComboFindGuid = m;

            var tracked = (IDictionary)prog.GetField("TrackedFiles").GetValue(null);
            var heroes = (IEnumerable)tracked[(ushort)0x75];
            sb.Append("[");
            bool firstH = true;
            var only = Environment.GetEnvironmentVariable("HOOK_HERO");
            foreach (ulong hg in heroes) {
                try {
                    var hero = Inst("STUHero", hg);
                    if (hero == null) continue;
                    string name = Str(RefGuid(F(hero, "m_0EDCE350")));
                    if (string.IsNullOrEmpty(name)) continue;
                    if (!string.IsNullOrEmpty(only) && name != only) continue;
                    var heroSb = new StringBuilder();
                    heroSb.Append("{\"guid\":" + Q(Fn(hg)) + ",\"name\":" + Q(name) + ",\"loadouts\":[");
                    bool f1 = true;
                    var lo = F(hero, "m_heroLoadout") as Array;
                    if (lo != null) foreach (var r in lo) {
                        ulong g = RefGuid(r); var l = Inst("STULoadout", g); if (l == null) continue;
                        heroSb.Append((f1 ? "" : ",") + "{\"guid\":" + Q(Fn(g)) + ",\"name\":" + Q(Str(RefGuid(F(l, "m_name")))) +
                            ",\"category\":" + Q(Convert.ToString(F(l, "m_category"))) + ",\"button\":" + Q(Fn(RefGuid(F(l, "m_logicalButton")))) + "}");
                        f1 = false;
                    }
                    heroSb.Append("],\"graphs\":[");
                    // графы: из компонентов игровой сущности героя
                    var graphs = new List<KeyValuePair<object, string>>();
                    // сущность героя и те, от которых она унаследована (m_8B9A461F / m_04A8896C)
                    var ents = new List<object>(); var seenE = new HashSet<ulong>();
                    var queue = new Queue<ulong>(); queue.Enqueue(RefGuid(F(hero, "m_gameplayEntity")));
                    // плюс все сущности, на которые ссылается описание героя (оружие и т.п.), и графы напрямую
                    var heroRefs = new HashSet<ulong>();
                    Walk(hero, heroRefs, new HashSet<string>(), new HashSet<object>(new RefEq()), 0);
                    var extraGraphs = new List<ulong>();
                    foreach (var r in heroRefs) {
                        var ty = (ushort)TypeOf.Invoke(null, new object[] { r });
                        if (ty == 0x03) queue.Enqueue(r); else if (ty == 0x1B) extraGraphs.Add(r);
                    }
                    while (queue.Count > 0 && ents.Count < 40) {
                        var eg = queue.Dequeue(); if (eg == 0 || !seenE.Add(eg)) continue;
                        var e0 = Inst("STUEntityDefinition", eg); if (e0 == null) continue;
                        ents.Add(e0);
                        queue.Enqueue(RefGuid(F(e0, "m_8B9A461F"))); queue.Enqueue(RefGuid(F(e0, "m_04A8896C")));
                    }
                    foreach (var ent in ents) foreach (var comp in Values(F(ent, "m_componentMap"))) {
                        if (comp == null) continue;
                        string cn = comp.GetType().Name;
                        if (cn == "STUStatescriptComponent") {
                            var arr = F(comp, "m_B634821A") as Array;
                            if (arr != null) foreach (var gw in arr) graphs.Add(new KeyValuePair<object, string>(gw, "script"));
                        } else if (cn == "STUWeaponComponent") {
                            var arr = F(comp, "m_weapons") as Array;
                            if (arr != null) foreach (var wd in arr) { var gw = F(wd, "m_graph"); if (gw != null) graphs.Add(new KeyValuePair<object, string>(gw, "weapon")); }
                            // скрипты оружия (m_script, m_managerScript) — отдельные ассеты, в них тоже графы
                            var cr = new HashSet<ulong>();
                            Walk(comp, cr, new HashSet<string>(), new HashSet<object>(new RefEq()), 0);
                            foreach (var r in cr) {
                                var ty = (ushort)TypeOf.Invoke(null, new object[] { r });
                                if (ty == 0x1B) { graphs.Add(new KeyValuePair<object, string>(r, "weapon")); continue; }
                                try {
                                    var stu = OpenSTU.Invoke(null, new object[] { r });
                                    var sr = new HashSet<ulong>();
                                    Walk(stu, sr, new HashSet<string>(), new HashSet<object>(new RefEq()), 0);
                                    foreach (var r2 in sr) if ((ushort)TypeOf.Invoke(null, new object[] { r2 }) == 0x1B) { graphs.Add(new KeyValuePair<object, string>(r2, "weapon")); }
                                } catch { }
                            }
                        }
                    }
                    foreach (var xg in extraGraphs) graphs.Add(new KeyValuePair<object, string>(xg, "hero"));
                    bool f2 = true; var seenG = new HashSet<ulong>();
                    foreach (var kv in graphs) {
                        try {
                            ulong gg = kv.Key is ulong ? (ulong)kv.Key : RefGuid(F(kv.Key, "m_graph"));
                            if (!seenG.Add(gg)) continue;
                            var graph = Inst("STUStatescriptGraph", gg);
                            var refs = new HashSet<ulong>(); var types = new HashSet<string>();
                            if (graph != null) Walk(graph, refs, types, new HashSet<object>(new RefEq()), 0);
                            var ci = Activator.CreateInstance(ComboInfoT);
                            var pars = ComboFindGraph.GetParameters();
                            object ctx = pars[3].ParameterType.IsValueType ? Activator.CreateInstance(pars[3].ParameterType) : null;
                            try { if (kv.Key is ulong) ComboFindGuid.Invoke(null, new object[] { ci, gg, null, ctx }); else ComboFindGraph.Invoke(null, new object[] { ci, kv.Key, null, ctx }); } catch (Exception e) { log.AppendLine("combo " + Fn(gg) + ": " + e.InnerException); }
                            var sounds = Keys(ComboInfoT.GetField("m_sounds").GetValue(ci));
                            // узлы графа: тип и ссылки на эффекты/сущности/способности; для каждой ссылки — её звуки
                            var nodesSb = new StringBuilder("[");
                            var nodes = graph == null ? null : F(graph, "m_nodes") as Array;
                            if (nodes != null) for (int ni = 0; ni < nodes.Length; ni++) {
                                var node = nodes.GetValue(ni); if (node == null) continue;
                                var nr = new HashSet<ulong>(); var nt = new HashSet<string>();
                                NodeOnly = true; Walk(node, nr, nt, new HashSet<object>(new RefEq()), 0); NodeOnly = false;
                                var tr = new HashSet<ulong>();
                                Walk(node, tr, new HashSet<string>(), new HashSet<object>(new RefEq()), 0);
                                var keep = new List<ulong>(); var keepT = new List<ulong>();
                                foreach (var r in nr) { var ty = (ushort)TypeOf.Invoke(null, new object[] { r }); if (ty == 0x0D || ty == 0x03 || ty == 0x9E || ty == 0x06) keep.Add(r); }
                                foreach (var r in tr) { var ty = (ushort)TypeOf.Invoke(null, new object[] { r }); if (ty == 0x0D || ty == 0x9E) keepT.Add(r); }
                                if (keep.Count == 0 && keepT.Count == 0) continue;
                                nodesSb.Append((nodesSb.Length > 1 ? "," : "") + "{\"i\":" + ni + ",\"t\":" + Q(node.GetType().Name) + ",\"r\":" + Arr(keep, true) + ",\"tr\":" + Arr(keepT, true) + "}");
                                keep.AddRange(keepT);
                                foreach (var r in keep) if (!RefSounds.ContainsKey(r)) {
                                    var ty = (ushort)TypeOf.Invoke(null, new object[] { r });
                                    if (ty == 0x9E) { RefSounds[r] = null; continue; }
                                    var c2 = Activator.CreateInstance(ComboInfoT);
                                    try { ComboFindGuid.Invoke(null, new object[] { c2, r, null, ctx }); } catch { }
                                    RefSounds[r] = Keys(ComboInfoT.GetField("m_sounds").GetValue(c2));
                                }
                            }
                            nodesSb.Append("]");
                            heroSb.Append((f2 ? "" : ",") + "{\"guid\":" + Q(Fn(gg)) + ",\"from\":" + Q(kv.Value) + ",\"nodes\":" + nodesSb.ToString() +
                                ",\"volley\":" + (types.Contains("STUStatescriptStateWeaponVolley") ? "true" : "false") +
                                ",\"ability\":" + (types.Contains("STUStatescriptStateAbility") ? "true" : "false") +
                                ",\"refs\":" + Arr(refs, true) + ",\"sounds\":" + Arr(sounds, false) + "}");
                            f2 = false;
                        } catch (Exception e) { log.AppendLine("graph: " + e); }
                    }
                    heroSb.Append("]}");
                    sb.Append((firstH ? "" : ",\n") + heroSb.ToString());
                    firstH = false;
                    Console.Error.WriteLine("hook: " + name + " graphs=" + graphs.Count);
                } catch (Exception e) { log.AppendLine("hero " + hg + ": " + e); }
            }
            sb.Append("]");
            // словарь ссылка → звуковые группы
            var rs = new StringBuilder("{"); bool fr = true;
            foreach (var kv in RefSounds) { if (kv.Value == null) continue; rs.Append((fr ? "" : ",") + Q(Fn(kv.Key)) + ":" + Arr(kv.Value, false)); fr = false; }
            File.WriteAllText(outp + ".refs.json", rs.Append("}").ToString());
        } catch (Exception e) { log.AppendLine("ERR " + e); }
        File.WriteAllText(outp, sb.ToString());
        File.WriteAllText(outp + ".log", log.ToString());
        Environment.Exit(0);
    }

    class RefEq : IEqualityComparer<object> {
        public new bool Equals(object a, object b) { return ReferenceEquals(a, b); }
        public int GetHashCode(object o) { return System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(o); }
    }

    static object Inst(string type, ulong guid) {
        if (guid == 0) return null;
        var t = TL.GetType("TankLib.STU.Types." + type);
        try { return GetInst.MakeGenericMethod(t).Invoke(null, new object[] { guid }); } catch { return null; }
    }
    static object F(object o, string name) {
        if (o == null) return null;
        var f = o.GetType().GetField(name, ALL);
        return f == null ? null : f.GetValue(o);
    }
    static ulong RefGuid(object r) {
        if (r == null) return 0;
        if (r is ulong) return (ulong)r;
        var f = r.GetType().GetField("GUID", ALL);
        if (f == null) return 0;
        var v = f.GetValue(r);
        if (v is ulong) return (ulong)v;
        var g = v.GetType().GetField("GUID", ALL);
        return g == null ? 0 : (ulong)g.GetValue(v);
    }
    static string Str(ulong g) { if (g == 0) return null; try { return (string)GetString.Invoke(null, new object[] { g }); } catch { return null; } }
    static string Fn(ulong g) { if (g == 0) return ""; try { return (string)GetFileName.Invoke(null, new object[] { g }); } catch { return g.ToString("X"); } }
    static IEnumerable<object> Values(object map) {
        var res = new List<object>();
        if (map == null) return res;
        var d = map as IDictionary;
        if (d != null) { foreach (var v in d.Values) res.Add(v); return res; }
        var e = map as IEnumerable;
        if (e != null) foreach (var it in e) {
            if (it == null) continue;
            var p = it.GetType().GetProperty("Value");
            res.Add(p != null ? p.GetValue(it, null) : it);
        }
        return res;
    }
    static List<ulong> Keys(object dict) {
        var res = new List<ulong>();
        var d = dict as IDictionary; if (d == null) return res;
        foreach (var k in d.Keys) res.Add(Convert.ToUInt64(k));
        return res;
    }
    static void Walk(object o, HashSet<ulong> refs, HashSet<string> types, HashSet<object> seen, int depth) {
        if (o == null || depth > 40) return;
        var t = o.GetType();
        if (t.IsPrimitive || o is string || t.IsEnum) return;
        if (!t.IsValueType && !seen.Add(o)) return;
        if (t.IsArray) { foreach (var x in (Array)o) Walk(x, refs, types, seen, depth + 1); return; }
        if (t.Assembly != TL) return;
        if (depth > 0 && NodeBase != null && NodeBase.IsAssignableFrom(t) && NodeOnly) return;
        types.Add(t.Name);
        if (t.Name.StartsWith("teStructuredDataAssetRef") || t.Name == "teResourceGUID") { ulong g = RefGuid(o); if (g != 0) refs.Add(g); return; }
        foreach (var f in t.GetFields(ALL)) {
            var v = f.GetValue(o);
            if (v is ulong) { ulong g = (ulong)v; if (g != 0 && (g >> 48) != 0) refs.Add(g); continue; }
            Walk(v, refs, types, seen, depth + 1);
        }
    }
    static string Q(string s) {
        if (s == null) return "null";
        var b = new StringBuilder("\"");
        foreach (var c in s) { if (c == '"' || c == '\\') b.Append('\\').Append(c); else if (c < 32) b.Append(' '); else b.Append(c); }
        return b.Append('"').ToString();
    }
    static string Arr(IEnumerable<ulong> xs, bool typed) {
        var b = new StringBuilder("["); bool f = true;
        foreach (var x in xs) { var n = Fn(x); if (typed && n.Length == 0) continue; b.Append((f ? "" : ",") + Q(n)); f = false; }
        return b.Append("]").ToString();
    }
}
