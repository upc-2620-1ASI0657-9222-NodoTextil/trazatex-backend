import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { ApiService } from '../../core/api.service';
import { StoreService } from '../../core/store.service';
import { GLayout, bloques, layout } from './genealogy';
import { TrazabilidadPage } from './trazabilidad.page';
function example(complete: boolean): StoreService {
  const batches = (complete ? ['A', 'B', 'C'] : ['A']).map(id => ({ id, empresaId: id === 'C' ? 'Tejeduría' : 'Hilandería', fechaRegistro: '2026-10-24', cantidadKg: 50 }));
  const process = { id: 'P', empresaId: 'Hilandería', entradas: [{ loteId: 'A' }, { loteId: 'B' }], salidasIds: ['C'] };
  return {
    nombreEmpresa: (id: string) => id,
    lotes: () => batches,
    lote: (id: string) => batches.find(batch => batch.id === id),
    procesos: () => [process], divisiones: () => [], controles: () => [], transferenciasDe: () => [],
    padres: (id: string) => id === 'C' ? ['A', 'B'] : [],
    hijos: (id: string) => ['A', 'B'].includes(id) ? ['C'] : [],
    procesosConsumidores: (id: string) => ['A', 'B'].includes(id) ? [process] : [],
  } as unknown as StoreService;
}
describe('Representación de genealogías reales', () => {
  it('mantiene una mezcla entre empresas con todos sus enlaces reales', () => {
    const store = example(true);
    const blocks = bloques(store);
    expect(blocks).toHaveLength(1);
    expect(new Set(blocks[0].lotes)).toEqual(new Set(['A', 'B', 'C']));
    const graph = layout(store, blocks[0].lotes, false);
    expect(new Set(graph.nodes.map(node => node.id))).toEqual(new Set(['A', 'B', 'C', 'P']));
    expect(graph.edges.map(edge => [edge.from, edge.to])).toEqual([['A', 'P'], ['B', 'P'], ['P', 'C']]);
    expect(graph.companies).toHaveLength(2);
  });
  it('no inventa lotes ni rompe el dibujo mientras faltan referencias por cargar', () => {
    const store = example(false);
    const blocks = bloques(store);
    expect(blocks[0].lotes).toEqual(['A']);
    const graph = layout(store, blocks[0].lotes, false);
    expect(graph.nodes.map(node => node.id)).toEqual(['A', 'P']);
    expect(graph.edges.map(edge => [edge.from, edge.to])).toEqual([['A', 'P']]);
    expect(graph.nodes.every(node => Number.isFinite(node.x) && Number.isFinite(node.y))).toBe(true);
  });
});

// Un padre del que salen tres lotes (por división o por transformación); dos se transfieren y uno se queda.
function hermanos(via: 'division' | 'proceso'): StoreService {
  const lotes = ['PADRE', 'H1', 'H2', 'H3'].map(id => ({ id, empresaId: id === 'H1' || id === 'H2' ? 'Andina' : 'Pima', fechaRegistro: '2026-10-24' }));
  const salidas = ['H1', 'H2', 'H3'];
  return {
    nombreEmpresa: (id: string) => id,
    lote: (id: string) => lotes.find(l => l.id === id),
    divisiones: () => via === 'division' ? [{ id: 'N', loteOrigenId: 'PADRE', lotesHijosIds: salidas, empresaId: 'Pima' }] : [],
    procesos: () => via === 'proceso' ? [{ id: 'N', empresaId: 'Pima', entradas: [{ loteId: 'PADRE' }], salidasIds: salidas }] : [],
    controles: () => [],
  } as unknown as StoreService;
}
// Nodos ajenos a una flecha que su trazo atraviesa: así un hermano parecía el padre de los otros.
function atravesados(graph: GLayout): string[] {
  return graph.edges.flatMap(edge => {
    const [, x1, y1, mx, y2, x2] = /^M(\S+) (\S+)H(\S+?)(?:V(\S+)H(\S+))?$/.exec(edge.d)!.map(Number);
    const tramos = Number.isNaN(y2) ? [[x1, y1, mx, y1]] : [[x1, y1, mx, y1], [mx, y1, mx, y2], [mx, y2, x2, y2]];
    return graph.nodes.filter(n => n.id !== edge.from && n.id !== edge.to && tramos.some(([ax, ay, bx, by]) =>
      Math.min(ax, bx) < n.x + n.w && Math.max(ax, bx) > n.x && Math.min(ay, by) < n.y + n.h && Math.max(ay, by) > n.y))
      .map(n => edge.id + ' cruza ' + n.id);
  });
}
describe('Hermanos tras una transferencia parcial', () => {
  it.each(['division', 'proceso'] as const)('quedan al mismo nivel y cuelgan del mismo nodo (%s)', via => {
    const graph = layout(hermanos(via), ['PADRE', 'H1', 'H2', 'H3'], false);
    const nodo = (id: string) => graph.nodes.find(n => n.id === id)!;
    const hijos = ['H1', 'H2', 'H3'];
    expect(new Set(hijos.map(id => nodo(id).x)).size).toBe(1);
    expect(new Set(hijos.map(id => nodo(id).depth))).toEqual(new Set([2]));
    for (const id of hijos) expect(graph.edges.filter(e => e.to === id).map(e => e.from)).toEqual(['N']);
    expect(atravesados(graph)).toEqual([]);
  });

  it('muestra la transferencia como cambio de empresa, rotulada solo en los transferidos', () => {
    const graph = layout(hermanos('division'), ['PADRE', 'H1', 'H2', 'H3'], false);
    expect(graph.edges.filter(e => e.label).map(e => [e.to, e.label!.text]))
      .toEqual([['H1', 'Transferido de Pima'], ['H2', 'Transferido de Pima']]);
    const [pima, andina] = graph.companies;
    expect([pima.empresaId, andina.empresaId]).toEqual(['Pima', 'Andina']);
    expect(andina.y).toBeGreaterThanOrEqual(pima.y + pima.h);
    for (const n of graph.nodes) {
      const franja = n.empresaId === 'Pima' ? pima : andina;
      expect(n.y).toBeGreaterThan(franja.y);
      expect(n.y + n.h).toBeLessThanOrEqual(franja.y + franja.h);
    }
  });
});

const EMPRESA = 'company-own';
function lote(id: string, phase: string, dia: number) {
  return { id, traceabilityId: 'TT-' + id, qrCode: 'QR-' + id, companyId: EMPRESA, name: id, materialType: 'Algodón',
    quantityKg: 1, phase, qualityStatus: 'NOT_REVIEWED', finalProduct: false, createdAt: `2026-01-0${dia}T10:00:00Z` };
}
const nodoLinaje = (id: string, phase: string, dia: number, level: number) =>
  ({ ...lote(id, phase, dia), kind: 'BATCH', access: 'OWN', businessName: 'Hilandería', level });
const linaje = (nodes: unknown[], edges: unknown[] = []) => ({ complete: true, truncated: false, nodes, edges });

describe('Genealogía mientras se cargan las relaciones', () => {
  const calls: string[] = [];
  let responderPadre: (value: unknown) => void;
  let fallarPadre: (error: Error) => void;

  beforeEach(() => {
    HTMLElement.prototype.scrollTo ??= () => {}; // jsdom no lo implementa
    calls.length = 0;
    sessionStorage.setItem('trazatex.auth', JSON.stringify({ token: 't', expiresAt: new Date(Date.now() + 3600000).toISOString(),
      user: { id: 'u', companyId: EMPRESA, email: 'o@example.test', firstName: 'A', lastName: 'B', position: 'P', role: 'OPERATOR', status: 'ACTIVE' } }));
    const padre = new Promise((resolve, reject) => { responderPadre = resolve; fallarPadre = reject; });
    // La lista llega con los más nuevos primero; el primer linaje que pide el store no toca a PADRE ni a HIJO.
    const listas: Record<string, unknown[]> = {
      '/batches': [lote('SUELTO', 'AVAILABLE', 3), lote('HIJO', 'AVAILABLE', 2), lote('PADRE', 'SPLIT', 1)],
    };
    const api = {
      all: async (path: string) => listas[path] ?? [],
      request: async (_method: string, path: string) => {
        calls.push(path);
        if (path === '/traceability/batches/SUELTO/lineage') return linaje([nodoLinaje('SUELTO', 'AVAILABLE', 3, 0)]);
        if (path === '/traceability/batches/PADRE/lineage') return padre;
        if (path === '/machines') return [];
        throw new Error('sin respuesta de prueba: ' + path);
      },
    };
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: ApiService, useValue: api }] });
  });
  afterEach(() => sessionStorage.clear());

  async function abrir() {
    const fixture = TestBed.createComponent(TrazabilidadPage);
    const el = fixture.nativeElement as HTMLElement;
    const ver = async (check: () => void) => vi.waitFor(() => { fixture.detectChanges(); check(); });
    await ver(() => expect(calls).toContain('/traceability/batches/PADRE/lineage'));
    return { page: fixture.componentInstance, el, ver };
  }

  it('no muestra bloques parciales: enseña la carga y después las genealogías ya unidas', async () => {
    const { page, el, ver } = await abrir();
    expect(el.querySelector('.tree-loading')?.textContent).toContain('Cargando genealogía…');
    expect(el.querySelector('.trace-block-nav')).toBeNull();
    expect(el.querySelectorAll('[data-node]')).toHaveLength(0);

    responderPadre(linaje(
      [nodoLinaje('PADRE', 'SPLIT', 1, 0), nodoLinaje('HIJO', 'AVAILABLE', 2, 1), nodoLinaje('HERMANO', 'AVAILABLE', 2, 1)],
      [{ type: 'SPLIT_INTO', from: 'PADRE', to: 'HIJO' }, { type: 'SPLIT_INTO', from: 'PADRE', to: 'HERMANO' }]));

    await ver(() => expect(el.querySelector('.tree-loading')).toBeNull());
    expect(page.visibles().map(b => [...b.lotes].sort())).toEqual([['TT-HERMANO', 'TT-HIJO', 'TT-PADRE'], ['TT-SUELTO']]);
    expect(el.querySelectorAll('.block-select option')).toHaveLength(2);
    // HIJO salió como descendiente de PADRE: no hizo falta pedir su linaje.
    expect(calls).not.toContain('/traceability/batches/HIJO/lineage');
  });

  it('si un linaje falla no se queda cargando y avisa', async () => {
    const { el, ver } = await abrir();
    fallarPadre(new Error('sin conexión'));
    await ver(() => expect(el.querySelector('.tree-loading')).toBeNull());
    expect(el.textContent).toContain('No se pudo cargar parte de la genealogía');
  });
});
