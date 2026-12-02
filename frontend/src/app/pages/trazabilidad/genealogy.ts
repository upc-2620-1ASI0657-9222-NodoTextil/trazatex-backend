import { StoreService } from '../../core/store.service';

export type NodeKind = 'lote' | 'proceso' | 'division' | 'control';

export interface GNode {
  id: string;
  kind: NodeKind;
  empresaId: string;
  depth: number;
  col: number;
  row: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GEdge {
  id: string;
  from: string;
  to: string;
  kind: 'flow' | 'control';
  d: string;
  label?: { text: string; x: number; y: number };
}

export interface GCompany {
  empresaId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GLayout {
  nodes: GNode[];
  edges: GEdge[];
  companies: GCompany[];
  width: number;
  height: number;
  parents: Map<string, string[]>;
  children: Map<string, string[]>;
}

export interface Bloque {
  id: string;
  raices: string[];
  lotes: string[];
}

const SLOT_W = 228;
const SLOT_H = 106;
const LANE_GAP = 18;
const PAD_X = 18;
const PAD_Y = 10;
const HEAD_H = 45;
const SIZE: Record<NodeKind, { w: number; h: number }> = {
  lote: { w: 176, h: 80 },
  proceso: { w: 160, h: 50 },
  division: { w: 104, h: 36 },
  control: { w: 116, h: 38 },
};

export function bloques(store: StoreService): Bloque[] {
  const seen = new Set<string>();
  const out: Bloque[] = [];
  const lotes = [...store.lotes()].sort((a, b) => a.fechaRegistro.localeCompare(b.fechaRegistro));
  for (const l of lotes) {
    if (seen.has(l.id)) continue;
    const comp: string[] = [];
    const stack = [l.id];
    while (stack.length) {
      const cur = stack.pop()!;
      if (seen.has(cur) || !store.lote(cur)) continue;
      seen.add(cur);
      comp.push(cur);
      stack.push(...store.padres(cur), ...store.hijos(cur));

      store.procesosConsumidores(cur).forEach((p) => stack.push(...p.entradas.map((e) => e.loteId)));
    }
    const raices = comp.filter((id) => store.padres(id).length === 0).sort();
    out.push({ id: 'BG-' + raices.join('+'), raices, lotes: comp });
  }
  return out;
}

export function layout(store: StoreService, loteIds: string[], conControles: boolean): GLayout {
  const kinds = new Map<string, NodeKind>();
  const empresa = new Map<string, string>();
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const edgesRaw: { from: string; to: string; kind: 'flow' | 'control' }[] = [];
  const link = (from: string, to: string, kind: 'flow' | 'control' = 'flow') => {
    edgesRaw.push({ from, to, kind });
    parents.set(to, [...(parents.get(to) ?? []), from]);
    children.set(from, [...(children.get(from) ?? []), to]);
  };

  const set = new Set(loteIds);
  for (const id of loteIds) {
    const l = store.lote(id)!;
    kinds.set(id, 'lote');
    empresa.set(id, l.empresaId);
  }
  for (const d of store.divisiones()) {
    if (!set.has(d.loteOrigenId)) continue;
    kinds.set(d.id, 'division');
    empresa.set(d.id, d.empresaId);
    link(d.loteOrigenId, d.id);
    d.lotesHijosIds.filter(h => set.has(h)).forEach((h) => link(d.id, h));
  }
  for (const p of store.procesos()) {
    if (!p.entradas.some((e) => set.has(e.loteId))) continue;
    kinds.set(p.id, 'proceso');
    empresa.set(p.id, p.empresaId);
    p.entradas.filter(e => set.has(e.loteId)).forEach((e) => link(e.loteId, p.id));
    p.salidasIds.filter(s => set.has(s)).forEach((s) => link(p.id, s));
  }
  if (conControles) {
    for (const c of store.controles()) {
      if (!set.has(c.loteId)) continue;
      kinds.set(c.id, 'control');

      empresa.set(c.id, store.lote(c.loteId)!.empresaId);
      link(c.loteId, c.id, 'control');
    }
  }

  const depth = new Map<string, number>();
  const ids = [...kinds.keys()];
  const visit = (id: string): number => {
    if (depth.has(id)) return depth.get(id)!;
    depth.set(id, 0);
    const ps = parents.get(id) ?? [];
    const d = ps.length ? Math.max(...ps.map(visit)) + 1 : 0;
    depth.set(id, d);
    return d;
  };
  ids.forEach(visit);

  const minDepth = new Map<string, number>();
  ids.forEach((id) => {
    const e = empresa.get(id)!;
    minDepth.set(e, Math.min(minDepth.get(e) ?? Infinity, depth.get(id)!));
  });
  const companies = [...minDepth.keys()].sort((a, b) => minDepth.get(a)! - minDepth.get(b)! || a.localeCompare(b));

  // La columna depende solo de la profundidad: así los hermanos quedan al mismo nivel aunque
  // estén en empresas distintas. Cada empresa es una franja horizontal.
  const cols = Math.max(0, ...[...depth.values()]) + 1;
  const rowOf = new Map<string, number>();
  const order = new Map(ids.map((id, i) => [id, i]));
  const laneRows = new Map<string, number>();
  for (const e of companies) {
    const lane = ids.filter((id) => empresa.get(id) === e);
    const inLane = new Set(lane);
    const column = (c: number) => lane.filter((id) => depth.get(id) === c);
    for (let c = 0; c < cols; c++) {
      const inCol = column(c);
      const desired = (id: string) => {
        const ps = (parents.get(id) ?? []).filter((p) => inLane.has(p) && rowOf.has(p));
        return ps.length ? ps.reduce((s, p) => s + rowOf.get(p)!, 0) / ps.length : order.get(id)! * 0.001;
      };
      inCol.sort((a, b) => desired(a) - desired(b) || (kinds.get(a) === 'control' ? 1 : 0) - (kinds.get(b) === 'control' ? 1 : 0) || a.localeCompare(b));
      let next = 0;
      for (const id of inCol) {
        const r = Math.max(next, Math.round(desired(id)));
        rowOf.set(id, r);
        next = r + 1;
      }
    }

    for (let c = cols - 1; c >= 0; c--) {
      const inCol = column(c).sort((a, b) => rowOf.get(a)! - rowOf.get(b)!);
      inCol.forEach((id, i) => {
        const ch = (children.get(id) ?? []).filter((k) => inLane.has(k) && kinds.get(k) !== 'control');
        if (!ch.length) return;
        const target = Math.round(Math.min(...ch.map((k) => rowOf.get(k)!)));
        const prev = i > 0 ? rowOf.get(inCol[i - 1])! : -1;
        const nextRow = i < inCol.length - 1 ? rowOf.get(inCol[i + 1])! : Infinity;
        if (target > rowOf.get(id)! && target > prev && target < nextRow) rowOf.set(id, target);
      });
    }
    laneRows.set(e, Math.max(...lane.map((id) => rowOf.get(id)!)) + 1);
  }

  const width = ids.length ? PAD_X * 2 + 32 + (cols - 1) * SLOT_W + SIZE.lote.w : 400;
  let top = PAD_Y;
  const companyBoxes: GCompany[] = companies.map((e) => {
    const h = HEAD_H + laneRows.get(e)! * SLOT_H + PAD_Y;
    const box = { empresaId: e, x: PAD_X, y: top, w: width - PAD_X * 2, h };
    top += h + LANE_GAP;
    return box;
  });
  const laneOf = new Map(companyBoxes.map((c) => [c.empresaId, c]));

  const nodes: GNode[] = ids.map((id) => {
    const k = kinds.get(id)!;
    const s = SIZE[k];
    const c = depth.get(id)!;
    const slotX = PAD_X + 16 + c * SLOT_W;
    const slotY = laneOf.get(empresa.get(id)!)!.y + HEAD_H + 18 + rowOf.get(id)! * SLOT_H;
    return {
      id,
      kind: k,
      empresaId: empresa.get(id)!,
      depth: c,
      col: c,
      row: rowOf.get(id)!,
      x: slotX + (SIZE.lote.w - s.w) / 2,
      y: slotY + (SIZE.lote.h - s.h) / 2,
      w: s.w,
      h: s.h,
    };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));

  const edges: GEdge[] = edgesRaw.map((e) => {
    const a = byId.get(e.from)!;
    const b = byId.get(e.to)!;
    const x1 = a.x + a.w;
    const y1 = a.y + a.h / 2;
    const x2 = b.x;
    const y2 = b.y + b.h / 2;
    const span = b.col - a.col;
    const mx = span <= 1 ? Math.round((x1 + x2) / 2) : x2 - 26;
    const d = y1 === y2 ? `M${x1} ${y1}H${x2}` : `M${x1} ${y1}H${mx}V${y2}H${x2}`;
    // Un lote que ya no está en la empresa que lo produjo se transfirió: se rotula sobre el lote.
    const label = a.empresaId !== b.empresaId && b.kind === 'lote'
      ? { text: 'Transferido de ' + store.nombreEmpresa(a.empresaId), x: b.x, y: b.y - 14 }
      : undefined;
    return { id: `${e.from}>${e.to}`, from: e.from, to: e.to, kind: e.kind, d, label };
  });

  return {
    nodes,
    edges,
    companies: companyBoxes,
    width,
    height: top - LANE_GAP + PAD_Y,
    parents,
    children,
  };
}

export function relacionados(L: GLayout, id: string, dir: 'ambos' | 'atras' | 'adelante'): Set<string> {
  const out = new Set<string>([id]);
  const walk = (map: Map<string, string[]>) => {
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop()!;
      for (const n of map.get(cur) ?? []) {
        if (!out.has(n)) {
          out.add(n);
          stack.push(n);
        }
      }
    }
  };
  if (dir !== 'adelante') walk(L.parents);
  if (dir !== 'atras') walk(L.children);
  return out;
}
