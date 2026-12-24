"""measure.py <rounds> <name=command> ...: runs the programs in turn, and compares them.

Each program is game-fixed.js of test/game.sh, so every one draws the same 900
frames. For each frame it takes the median over the rounds, which removes most of
the noise of a busy Mac, and then the median, p95, p99 and worst of the frames.
"low" to "high" is the range of the whole time over the rounds. The first program is
the one that the others are compared with. The state, the texts and the pixels of
frames 10, 100 and 300 must be the same in all.
"""
import json, re, resource, statistics, subprocess, sys, tempfile

rounds = int(sys.argv[1])
programs = dict(word.split("=", 1) for word in sys.argv[2:])
runs = {name: [] for name in programs}
for number in range(rounds):
    # Turn the order around in each second round.
    for name in list(programs)[:: 1 if number % 2 == 0 else -1]:
        before = resource.getrusage(resource.RUSAGE_CHILDREN)
        with tempfile.TemporaryFile() as output:
            subprocess.run(["/usr/bin/time", "-l", "sh", "-c", "exec " + programs[name]],
                           stdout=output, stderr=output)
            output.seek(0)
            text = output.read().decode(errors="replace")
        after = resource.getrusage(resource.RUSAGE_CHILDREN)
        found = re.search(r"^TIMES (.*)$", text, re.M)
        if not found or "FAILED" in text or "Uncaught" in text:
            sys.exit(f"{name} failed:\n" + text[-1500:])
        collections = re.findall(r"^GC \S+ (\S+) ms \w+ \(\w+\) (\S+) to (\S+) MB", text, re.M)
        allocated, left = 0.0, 0.0
        for _, start, end in collections:
            allocated += max(0.0, float(start) - left)
            left = float(end)
        runs[name].append({
            "times": [ms or 0 for ms in json.loads(found[1])],
            "state": re.findall(r"^(?:frame|game:|text:) ?.*$", text, re.M),
            "cpu": after.ru_utime + after.ru_stime - before.ru_utime - before.ru_stime,
            "memory": int(re.search(r"(\d+)\s+peak memory footprint", text)[1]) / 1e6,
            "collections": len(collections),
            "allocated": allocated,
        })

first = next(iter(programs))
print(f"{'':22}  sum ms (low to high)     change  median    p95    p99  worst   cpu s     MB  GCs  alloc MB")
sums = {}
for name, results in runs.items():
    # Frame 0 is the start.
    frames = [statistics.median(at) for at in zip(*(r["times"][1:] for r in results))]
    ordered = sorted(frames)
    rank = lambda share: ordered[int(len(ordered) * share)]
    totals = [sum(r["times"][1:]) for r in results]
    sums[name] = sum(frames)
    middle = lambda key: statistics.median(r[key] for r in results)
    same = all(r["state"] == runs[first][0]["state"] for r in results)
    print(f"{name:22} {sum(frames):7.0f} ({min(totals):.0f} to {max(totals):.0f})".ljust(47),
          f"{(sums[name] / sums[first] - 1) * 100:+6.1f}%  {rank(.5):6.2f} {rank(.95):6.2f} {rank(.99):6.2f}"
          f" {ordered[-1]:6.1f}  {middle('cpu'):6.2f} {middle('memory'):6.0f} {middle('collections'):4.0f}"
          f" {middle('allocated'):8.0f}  {'' if same else 'OTHER FRAMES'}", flush=True)
