"""Writes the plan's pictures into the directory given: factory-phase-{0..5}.svg (the v2 factory,
simplified, filled in phase by phase), factory-overview.svg (every box solid),
factory-builds-on.svg (the overview with the tool each box builds on), factory-who-decides.svg,
and factory-state.svg. All share one palette and box style."""
import sys

OUT = sys.argv[1]
PERSON, AGENT, CODE = ("#f0faf2", "#2f9e52"), ("#fff1f2", "#e11d48"), ("#eef2f7", "#334155")
INK, GREY, GREY_FILL, GREY_LINE, BG = "#1d1d1d", "#9ca3af", "#f3f4f6", "#d1d5db", "#f9fafb"

# id: (x, y, w, h, kind, label lines, phase it arrives in)
B = {
    "spec":    (30, 176, 112, 70, PERSON, ["Spec", "creation"], 3),
    "plan":    (170, 176, 112, 70, AGENT, ["Planning", "agents"], 3),
    "queue":   (310, 176, 112, 70, CODE, ["Task", "queue"], 3),
    "task":    (466, 176, 112, 70, AGENT, ["Task", "plan"], 2),
    "impl":    (606, 176, 112, 70, AGENT, ["Impl", "agent"], 2),
    "review":  (746, 176, 112, 70, AGENT, ["Reviewer", "agents"], 1),
    "verify":  (886, 176, 112, 70, CODE, ["Verify"], 1),
    "sandbox": (606, 276, 392, 50, CODE, ["Sandbox with tooling"], 2),
    "pr":      (1058, 176, 112, 70, CODE, ["Submit PR,", "watch CI"], 2),
    "gate":    (1198, 176, 112, 70, CODE, ["Merge", "gate"], 3),
    "human":   (1184, 276, 140, 50, PERSON, ["Human review"], 2),
    "deploy":  (1338, 176, 112, 70, CODE, ["Deploy,", "smoke test"], 5),
    "monitor": (1478, 176, 112, 70, CODE, ["Monitoring"], 5),
    "incident": (1338, 56, 252, 50, AGENT, ["Incident report, fix plan"], 5),
    "triage":  (310, 56, 252, 50, CODE, ["Triage: a fix is a ticket"], 5),
    "control": (310, 362, 1000, 40, CODE, ["Deterministic control: one state machine owns every transition"], 2),
}
# (from, to, path)
ARROWS = [
    ("spec", "plan", "M142 211 L170 211"), ("plan", "queue", "M282 211 L310 211"),
    ("queue", "task", "M422 211 L466 211"), ("task", "impl", "M578 211 L606 211"),
    ("impl", "review", "M718 211 L746 211"), ("review", "verify", "M858 211 L886 211"),
    ("sandbox", "impl", "M662 276 L662 246"), ("sandbox", "verify", "M942 276 L942 246"),
    ("verify", "pr", "M998 211 L1058 211"), ("pr", "gate", "M1170 211 L1198 211"),
    ("gate", "human", "M1254 246 L1254 276"), ("gate", "deploy", "M1310 211 L1338 211"),
    ("deploy", "monitor", "M1450 211 L1478 211"), ("monitor", "incident", "M1534 176 L1534 106"),
    ("incident", "triage", "M1338 81 L562 81"), ("triage", "queue", "M366 106 L366 176"),
]
NAMES = ["Decide and set up", "Crawl: shared tools, people still do everything",
         "Walk: one issue to one ready PR", "Walk: the gate and the queue",
         "Run: parallel and shared execution", "Run: right of merge"]


def box(x, y, w, h, kind, lines, state):
    fill, line, ink = (GREY_FILL, GREY_LINE, GREY) if state == "later" else (*kind, INK)
    dash = ' stroke-dasharray="6 5"' if state == "later" else ""
    out = [f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="8" fill="{fill}" stroke="{line}" '
           f'stroke-width="{5 if state == "new" else 2}"{dash}/>']
    top = y + h / 2 + 6 - 11 * (len(lines) - 1)
    for i, t in enumerate(lines):
        out.append(f'<text x="{x + w / 2}" y="{top + 22 * i}" font-size="16" font-weight="700" '
                   f'text-anchor="middle" fill="{ink}">{t}</text>')
    return out


for n in range(7):  # 6 is the overview: everything solid, nothing marked new
    whole = n == 6
    state = {k: "have" if whole else "later" if v[6] > n else "new" if v[6] == n else "have" for k, v in B.items()}
    s = ['<svg xmlns="http://www.w3.org/2000/svg" width="1620" height="470" viewBox="0 0 1620 470" '
         'font-family="system-ui, -apple-system, \'Segoe UI\', Helvetica, Arial, sans-serif">',
         '<defs>' + "".join(
             f'<marker id="{i}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" '
             f'orient="auto"><path d="M0 0L10 5L0 10z" fill="{c}"/></marker>' for i, c in (("on", INK), ("off", GREY_LINE))
         ) + '</defs>',
         f'<rect width="1620" height="470" fill="{BG}"/>',
         f'<text x="30" y="34" font-size="22" font-weight="700" fill="{INK}">{"The factory, simplified" if whole else f"After phase {n}: {NAMES[n]}"}</text>']
    loop_on = state["impl"] != "later"
    s.append(f'<rect x="450" y="138" width="564" height="204" rx="10" fill="none" '
             f'stroke="{INK if loop_on else GREY_LINE}" stroke-width="2" stroke-dasharray="8 6"/>')
    s.append(f'<text x="466" y="162" font-size="14" font-weight="700" fill="{"#6b7280" if loop_on else GREY}">'
             'Build loop, per task</text>')
    for a, b, d in ARROWS:
        on = state[a] != "later" and state[b] != "later"
        s.append(f'<path d="{d}" fill="none" stroke="{INK if on else GREY_LINE}" stroke-width="2" '
                 f'marker-end="url(#{"on" if on else "off"})"/>')
    for k, v in B.items():
        s += box(*v[:6], state[k])
    x = 30
    for label, kind, st in (("A person", PERSON, "have"), ("An agent", AGENT, "have"), ("Code", CODE, "have"),
                            ("New in this phase", CODE, "new"), ("Not built yet", CODE, "later"))[:3 if whole else 5]:
        s += box(x, 430, 26, 22, kind, [], st)
        s.append(f'<text x="{x + 36}" y="447" font-size="15" fill="{INK}">{label}</text>')
        x += 60 + 9 * len(label)
    s.append(f'<text x="1590" y="447" font-size="14" text-anchor="end" fill="#6b7280">'
             "Simplified from Taylor's software factory diagram</text>")
    s.append("</svg>")
    open(f"{OUT}/factory-overview.svg" if whole else f"{OUT}/factory-phase-{n}.svg", "w").write("\n".join(s) + "\n")


# ---- shared pieces for the three explanatory pictures
FONT = "system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif"
TOOLS = {"review-tools": "#7c3aed", "rollout-tools": "#7c3aed", "oncall-tools": "#7c3aed",
         "orch": "#2563eb", "bang": "#d97706", "DEGAS": "#0d9488", "new": "#6b7280"}


def head(w, h, title):
    return [f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" font-family="{FONT}">',
            f'<defs><marker id="on" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" '
            f'orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="{INK}"/></marker></defs>',
            f'<rect width="{w}" height="{h}" fill="{BG}"/>',
            f'<text x="30" y="34" font-size="22" font-weight="700" fill="{INK}">{title}</text>']


def legend(y, items=(("A person", PERSON), ("An agent", AGENT), ("Code", CODE))):
    out, x = [], 30
    for label, kind in items:
        out += box(x, y, 26, 22, kind, [], "have")
        out.append(f'<text x="{x + 36}" y="{y + 17}" font-size="15" fill="{INK}">{label}</text>')
        x += 60 + 9 * len(label)
    return out


def card(x, y, w, h, kind, title, lines):
    """A box with a bold title and plain lines under it."""
    out = [f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="8" fill="{kind[0]}" stroke="{kind[1]}" stroke-width="2"/>']
    top = y + h / 2 + 5 - 10 * len(lines)
    out.append(f'<text x="{x + w / 2}" y="{top}" font-size="16" font-weight="700" text-anchor="middle" fill="{INK}">{title}</text>')
    for i, t in enumerate(lines):
        out.append(f'<text x="{x + w / 2}" y="{top + 20 * (i + 1)}" font-size="14" text-anchor="middle" fill="{INK}">{t}</text>')
    return out


def arrow(d, label=None, lx=0, ly=0, both=False):
    out = [f'<path d="{d}" fill="none" stroke="{INK}" stroke-width="2" marker-end="url(#on)"'
           + (' marker-start="url(#on)"' if both else "") + "/>"]
    if label:
        out.append(f'<text x="{lx}" y="{ly}" font-size="13" font-style="italic" text-anchor="middle" fill="{INK}" '
                   f'stroke="{BG}" stroke-width="5" paint-order="stroke">{label}</text>')
    return out


def pills(cx, y, names):
    widths = [6.6 * len(n) + 14 for n in names]
    x, out = cx - (sum(widths) + 4 * (len(names) - 1)) / 2, []
    for n, w in zip(names, widths):
        out.append(f'<rect x="{x:.0f}" y="{y - 9}" width="{w:.0f}" height="18" rx="9" fill="{TOOLS[n]}"/>')
        out.append(f'<text x="{x + w / 2:.0f}" y="{y + 4}" font-size="11" font-weight="700" text-anchor="middle" fill="#fff">{n}</text>')
        x += w + 4
    return out


# ---- which tool each box builds on: the overview, with tags on the box edges
TAGS = {  # box: (tags on the top edge, tags on the bottom edge)
    "spec": (["orch", "new"], []), "plan": (["bang", "new"], []), "queue": ([], ["orch", "bang"]),
    "task": (["orch"], []), "impl": (["orch", "bang"], []), "review": (["review-tools"], ["orch", "bang"]),
    "verify": (["orch", "bang"], []), "sandbox": ([], ["new", "bang", "DEGAS"]), "pr": (["orch"], []),
    "gate": (["orch", "new"], []), "human": ([], ["review-tools", "orch"]), "deploy": (["rollout-tools"], ["new"]),
    "monitor": ([], ["new"]), "incident": (["oncall-tools", "new"], []), "triage": (["orch"], []),
    "control": ([], ["orch"]),
}
s = head(1620, 500, "Which tool each box builds on")
s.append('<rect x="450" y="138" width="564" height="204" rx="10" fill="none" stroke="#1d1d1d" stroke-width="2" stroke-dasharray="8 6"/>')
s.append('<text x="466" y="162" font-size="14" font-weight="700" fill="#6b7280">Build loop, per task</text>')
for a, b, d in ARROWS:
    s += arrow(d)
for k, v in B.items():
    s += box(*v[:6], "have")
for k, (top, bottom) in TAGS.items():
    x, y, w, h = B[k][:4]
    s += pills(x + w / 2, y, top) if top else []
    s += pills(x + w / 2, y + h, bottom) if bottom else []
x = 30
for name, text in (("review-tools", "Sarah's plugins: review-tools, rollout-tools, oncall-tools"), ("orch", "orch"), ("bang", "bang"),
                   ("DEGAS", "DEGAS, later"), ("new", "new, or what we already run")):
    s.append(f'<rect x="{x}" y="441" width="26" height="18" rx="9" fill="{TOOLS[name]}"/>')
    s.append(f'<text x="{x + 34}" y="455" font-size="15" fill="{INK}">{text}</text>')
    x += 60 + 8 * len(text)
s.append(f'<text x="1590" y="486" font-size="14" text-anchor="end" fill="#6b7280">Simplified from Taylor\'s software factory diagram</text>')
s.append("</svg>")
open(f"{OUT}/factory-builds-on.svg", "w").write("\n".join(s) + "\n")

# ---- who decides, phase by phase
COLS = ["Who writes the code", "Who checks the change", "Who merges", "When a person is asked"]
ROWS = [
    ("Today", [(PERSON, "A person", "with or without Claude"), (PERSON, "A colleague", "and CI"), (PERSON, "A person", ""),
               (PERSON, "Always", "")]),
    ("After phase 1", [(PERSON, "A person", "with or without Claude"), (PERSON, "A colleague", "after agents review and code verifies"),
                       (PERSON, "A person", ""), (PERSON, "Every pull request", "as today, with less left to catch")]),
    ("After phase 2", [(AGENT, "An agent", "one issue at a time"), (CODE, "Code", "verify and CI, after agents review"),
                       (PERSON, "A person", "every pull request"), (PERSON, "To merge, or at a stop", "a stop comes with a brief")]),
    ("After phase 3", [(AGENT, "An agent", "from a queue of planned tasks"), (CODE, "Code", "the merge gate, on evidence"),
                       (CODE, "Code, for low risk", "a person where a rule asks"), (PERSON, "When the repo's rule asks", "or at a stop")]),
    ("After phase 4", [(AGENT, "Agents", "several tasks at once"), (CODE, "Code", "plus tests written to break it"),
                       (CODE, "Code, for low risk", "a person where a rule asks"), (PERSON, "When the repo's rule asks", "one message, with the brief")]),
    ("After phase 5", [(AGENT, "Agents", "including fixes for incidents"), (CODE, "Code", "before merge and after deploy"),
                       (CODE, "Code, for low risk", "and it promotes to prod"), (PERSON, "A rule, a stop, or an incident", "the fix still goes through the gate")]),
]
s = head(1620, 90 + 78 * len(ROWS) + 50, "Who decides, phase by phase")
for i, c in enumerate(COLS):
    s.append(f'<text x="{370 + 340 * i - 160 + 20}" y="76" font-size="16" font-weight="700" fill="#6b7280">{c}</text>')
for r, (name, cells) in enumerate(ROWS):
    y = 90 + 78 * r
    s.append(f'<text x="30" y="{y + 38}" font-size="17" font-weight="700" fill="{INK}">{name}</text>')
    for i, (kind, title, sub) in enumerate(cells):
        s += card(230 + 340 * i, y, 320, 64, kind, title, [sub] if sub else [])
s += legend(90 + 78 * len(ROWS) + 12)
s.append("</svg>")
open(f"{OUT}/factory-who-decides.svg", "w").write("\n".join(s) + "\n")

# ---- where state lives
s = head(1620, 520, "Where state lives")
s.append('<rect x="30" y="70" width="640" height="380" rx="10" fill="none" stroke="#1d1d1d" stroke-width="2" stroke-dasharray="8 6"/>')
s.append('<text x="46" y="96" font-size="14" font-weight="700" fill="#6b7280">Started from your machine; the agents work in a Claude remote session</text>')
s.append(f'<rect x="820" y="70" width="520" height="380" rx="10" fill="#fff" stroke="{CODE[1]}" stroke-width="2"/>')
s.append('<text x="836" y="96" font-size="14" font-weight="700" fill="#6b7280">The shared record everyone sees: GitHub to start</text>')
s += arrow("M280 155 L420 155", "ask for a step", 350, 145)
s += arrow("M170 190 L170 250", "edit", 196, 224)
s += arrow("M530 190 L530 250", "record", 562, 224)
s += arrow("M420 180 L280 262", "run the checks", 380, 232)
s += arrow("M640 140 L820 140", "write at each stage", 730, 130)
s += arrow("M820 172 L640 172", "read fresh, every decision", 730, 192)
s += arrow("M1340 260 L1400 260", both=True)
s += card(60, 120, 220, 70, AGENT, "Agents", ["in a Claude remote session"])
s += card(420, 120, 220, 70, CODE, "Factory CLI", ["the state machine and gates"])
s += card(60, 250, 220, 70, CODE, "Remote checkout", ["the code, one per task"])
s += card(420, 250, 220, 70, CODE, "Local job state", ["stage, budgets, artifacts"])
s.append(f'<text x="350" y="372" font-size="14" text-anchor="middle" fill="{INK}">Local state is disposable: a crash resumes from it,</text>')
s.append(f'<text x="350" y="392" font-size="14" text-anchor="middle" fill="{INK}">and nothing here is the record. Agents never write to GitHub;</text>')
s.append(f'<text x="350" y="412" font-size="14" text-anchor="middle" fill="{INK}">they ask the CLI, and code decides.</text>')
s += card(850, 120, 220, 70, CODE, "Issue", ["the work, and who holds it"])
s += card(1090, 120, 220, 70, CODE, "Pull request", ["the change"])
s += card(850, 220, 220, 70, CODE, "Check on a commit", ["evidence for that commit only"])
s += card(1090, 220, 220, 70, CODE, "Rule files in the repo", ["read at the base of a change"])
s += card(850, 330, 460, 70, CODE, "Required checks, rulesets, merge queue", ["GitHub refuses a merge the evidence does not support"])
s += card(1400, 120, 190, 280, PERSON, "People", ["see all of it", "own each change", "agree the spec", "approve and merge", "where a rule asks"])
s += legend(476)
s.append("</svg>")
open(f"{OUT}/factory-state.svg", "w").write("\n".join(s) + "\n")
