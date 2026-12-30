import json
from pathlib import Path
from statistics import median

MODES = ("js", "scalar", "vector")
HOSTS = ("plain", "fast")
COUNTS = (16, 64, 1024, 8192)
KINDS = ("mask", "affine")

rows = {}
for host in HOSTS:
    for trial in (1, 2):
        lines = Path(f"{host}-{trial}.log").read_text().splitlines()
        assert lines[0].startswith("PARITY ")
        for line in lines[1:]:
            event = json.loads(line.removeprefix("TIME "))
            key = (host, trial, event["kind"], event["count"], event["round"])
            group = rows.setdefault(key, {})
            assert event["mode"] not in group and event["ns"] > 0
            group[event["mode"]] = event["ns"]

print("CPU nanoseconds per call, median [min–max], ratios paired within round")
print("| Host | Kernel | Count | Original JS | Scalar C | Vector C | JS ÷ vector | Scalar ÷ vector |")
print("|---|---|---:|---:|---:|---:|---:|---:|")
report = []
for host in HOSTS:
    for kind in KINDS:
        for count in COUNTS:
            series = [rows[host, trial, kind, count, round_]
                      for trial in (1, 2) for round_ in range(6)]
            assert len(series) == 12 and all(set(group) == set(MODES) for group in series)
            stats = {}
            for mode in MODES:
                samples = [group[mode] for group in series]
                stats[mode] = {"median": median(samples), "min": min(samples), "max": max(samples)}
            values = [f'{x["median"]:.1f} [{x["min"]:.1f}–{x["max"]:.1f}]' for x in stats.values()]
            ratios = {mode: median(group[mode] / group["vector"] for group in series)
                      for mode in ("js", "scalar")}
            report.append({"host":host, "kernel":kind, "count":count, "samples":len(series),
                           **stats, "pairedRatioVsVector":ratios})
            print(f"| {host} | {kind} | {count} | {' | '.join(values)} | "
                  f'{ratios["js"]:.2f}× | {ratios["scalar"]:.2f}× |')

Path("summary.json").write_text(json.dumps(report, indent=2) + "\n")
