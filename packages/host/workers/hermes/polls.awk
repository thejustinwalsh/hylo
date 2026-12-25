# awk -f polls.awk worker.c: adds HYLO_POLL before each jump back in the C of shermes, and
# makes each catch and finally pass on the end of the thread.
BEGIN { print "#include \"poll.h\"" }
/^[A-Za-z].*\) *\{ *$/ { split("", seen) } # a new function
match($0, /^L[0-9]+:/) { seen[substr($0, 1, RLENGTH - 1)] = 1 }
{
  line = $0
  if (line == "  if (tryState == 0) {") line = "  if (tryState == 0 || *hylo_worker_ended) {"
  while (match(line, /goto L[0-9]+;/)) {
    label = substr(line, RSTART + 5, RLENGTH - 6)
    if (label in seen) {
      # `{ ... }` keeps it one statement after an if without braces.
      line = substr(line, 1, RSTART - 1) "{ HYLO_POLL(shr); GOTO " label "; }" substr(line, RSTART + RLENGTH)
    } else {
      line = substr(line, 1, RSTART - 1) "GOTO " label ";" substr(line, RSTART + RLENGTH)
    }
  }
  gsub(/GOTO L/, "goto L", line)
  print line
}
