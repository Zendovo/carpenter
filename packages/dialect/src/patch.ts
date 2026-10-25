export interface PatchOp {
  op: "replace" | "add" | "remove";
  path: string;
  value?: unknown;
}

function unescapeToken(t: string): string {
  return t.replace(/~1/g, "/").replace(/~0/g, "~");
}

function getAt(doc: unknown, tokens: string[]): unknown {
  let cur: unknown = doc;
  for (const t of tokens) {
    if (cur == null) return undefined;
    if (Array.isArray(cur)) cur = cur[Number(t)];
    else if (typeof cur === "object") cur = (cur as Record<string, unknown>)[unescapeToken(t)];
    else return undefined;
  }
  return cur;
}

function setAt(doc: unknown, tokens: string[], value: unknown, remove: boolean): unknown {
  if (tokens.length === 0) return remove ? undefined : value;
  const head = tokens[0]!;
  const rest = tokens.slice(1);
  if (Array.isArray(doc)) {
    const idx = Number(head);
    if (rest.length === 0) {
      if (remove) doc.splice(idx, 1);
      else if (head === "-" || idx >= doc.length) doc.push(value);
      else doc[idx] = value;
      return doc;
    }
    doc[idx] = setAt(doc[idx], rest, value, remove);
    return doc;
  }
  if (typeof doc !== "object" || doc === null) throw new Error(`patch: cannot descend into ${typeof doc} at ${head}`);
  const obj = doc as Record<string, unknown>;
  if (rest.length === 0) {
    if (remove) delete obj[head];
    else obj[head] = value;
  } else {
    obj[head] = setAt(obj[head], rest, value, remove);
  }
  return doc;
}

export function applyPatch(doc: unknown, op: PatchOp): unknown {
  const tokens = op.path.split("/").filter(Boolean).map(unescapeToken);
  if (op.op === "replace") return setAt(doc, tokens, op.value, false);
  if (op.op === "add") return setAt(doc, tokens, op.value, false);
  if (op.op === "remove") return setAt(doc, tokens, undefined, true);
  throw new Error(`patch: unsupported op ${op.op}`);
}

export function applyPatches(doc: unknown, ops: PatchOp[]): unknown {
  let d = doc;
  for (const op of ops) d = applyPatch(d, op);
  return d;
}
