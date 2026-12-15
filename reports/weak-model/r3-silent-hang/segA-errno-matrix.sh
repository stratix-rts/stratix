#!/usr/bin/env bash
# R3 Seg A —— node 23.11.1 的 mkdir 挂死：到底「错误码驱动」还是「路径驱动」？
# R2 只在 /proc/1/nope 上证明了挂死，却由此推断「/tmp 配额耗尽(EDQUOT)会同样挂死」。
# 本段把 mkdir 的各类失败逐一测，并测别的 fs API ⇒ 判定挂死面到底有多大。
# 注意：rc 必须从命令本身取（不能经过管道），否则 head 会吃掉 timeout 的 124。
set -u
OUT="$(cd "$(dirname "$0")" && pwd)"
LOG="$OUT/segA-errno-matrix.log"
N23=/home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node
N26=/home/hotjp/.local/share/mise/installs/node/26.14.0/bin/node
TMO=8

: > "$LOG"
echo "=== SEG A START $(date +%T) ===" >> "$LOG"

rm -rf /tmp/r3-fixture; mkdir -p /tmp/r3-fixture/ro
chmod 0555 /tmp/r3-fixture/ro
echo x > /tmp/r3-fixture/afile

probe () {
  local tag="$1" node="$2" js="$3" want="$4"
  local ver tmp rc out verdict
  ver=$("$node" -v)
  tmp=$(mktemp)
  timeout $TMO "$node" -e "$js" > "$tmp" 2>&1
  rc=$?
  out=$(head -2 "$tmp" | tr '\n' ' ')
  rm -f "$tmp"
  case $rc in
    124) verdict="HANG" ;;
    137|143) verdict="HANG" ;;
    *) verdict="RETURN" ;;
  esac
  printf '%-30s %-10s %-8s rc=%-4s want=%-9s %s\n' "$tag" "$ver" "$verdict" "$rc" "$want" "${out:0:70}" >> "$LOG"
}

echo "--- A1: mkdir 的各类失败路径（同一个 node，逐条对照）---" >> "$LOG"
for N in $N23 $N26; do
  [ -x "$N" ] || continue
  probe "A1-rec-/proc/1/nope"        "$N" "require('fs').mkdirSync('/proc/1/nope',{recursive:true})" "ENOENT"
  probe "A2-norec-/proc/1/nope"      "$N" "require('fs').mkdirSync('/proc/1/nope')" "ENOENT"
  probe "A3-rec-/proc/nope"          "$N" "require('fs').mkdirSync('/proc/nope',{recursive:true})" "ENOENT"
  probe "A4-async-rec-/proc/1/nope"  "$N" "require('fs').promises.mkdir('/proc/1/nope',{recursive:true}).catch(e=>console.log('ERR',e.code))" "ENOENT"
  probe "A5-norec-ENOENT-tmpfs"      "$N" "require('fs').mkdirSync('/tmp/r3-no-parent-xyz/child')" "ENOENT"
  probe "A6-norec-EACCES"            "$N" "require('fs').mkdirSync('/tmp/r3-fixture/ro/child')" "EACCES"
  probe "A7-norec-ENOTDIR"           "$N" "require('fs').mkdirSync('/tmp/r3-fixture/afile/child')" "ENOTDIR"
  probe "A8-norec-EEXIST"            "$N" "require('fs').mkdirSync('/tmp/r3-fixture')" "EEXIST"
  probe "A9-norec-EROFS"             "$N" "require('fs').mkdirSync('/sys/nope')" "EROFS"
  probe "A10-rec-OK"                 "$N" "require('fs').mkdirSync('/tmp/r3-fixture/ok-'+process.pid,{recursive:true});console.log('made')" "OK"
  echo "" >> "$LOG"
done

echo "--- A11: 别的 fs API 在同一批路径上是否也挂（判「路径解析层」还是「mkdir 专属」）---" >> "$LOG"
for N in $N23 $N26; do
  [ -x "$N" ] || continue
  probe "A11a-statSync"       "$N" "require('fs').statSync('/proc/1/nope')" "ENOENT"
  probe "A11b-openSync"       "$N" "require('fs').openSync('/proc/1/nope','r')" "ENOENT"
  probe "A11c-writeFileSync"  "$N" "require('fs').writeFileSync('/proc/1/nope','x')" "ENOENT"
  probe "A11d-accessSync"     "$N" "require('fs').accessSync('/proc/1/nope')" "ENOENT"
  probe "A11e-readdirSync"    "$N" "require('fs').readdirSync('/proc/1/nope')" "ENOENT"
  echo "" >> "$LOG"
done

echo "=== SEG A DONE $(date +%T) ===" >> "$LOG"
cat "$LOG"
