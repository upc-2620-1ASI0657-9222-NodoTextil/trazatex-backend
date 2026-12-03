import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { ApiService } from './api.service';
import { StoreService } from './store.service';

const nodo = (id: string, level: number) => ({ id, traceabilityId: 'TT-' + id, qrCode: 'QR-' + id, companyId: 'otra', businessName: 'Otra',
  materialType: 'Algodón', phase: 'AVAILABLE', qualityStatus: 'NOT_REVIEWED', finalProduct: false, createdAt: '2026-01-01T00:00:00Z',
  kind: 'BATCH', access: 'SHARED', level });
const grafo = (...ids: string[]) => ({ complete: true, truncated: false, nodes: ids.map((id) => nodo(id, id === 'PADRE' ? -1 : 0)),
  edges: ids.filter((id) => id !== 'PADRE').map((id) => ({ type: 'SPLIT_INTO', from: 'PADRE', to: id })) });

describe('Punto 3: familia completa con caída al linaje de siempre', () => {
  const calls: string[] = [];
  let family: () => unknown;

  function crear() {
    calls.length = 0;
    const api = {
      all: async () => [],
      request: async (_method: string, path: string) => {
        calls.push(path);
        if (path.endsWith('/family')) return family();
        if (path.endsWith('/lineage')) return grafo('PADRE', 'MIO');
        throw new Error('sin respuesta de prueba: ' + path);
      },
    };
    TestBed.configureTestingModule({ providers: [{ provide: ApiService, useValue: api }] });
    return TestBed.inject(StoreService);
  }
  const error = (status: number, code?: string) => () => { throw new HttpErrorResponse({ status, error: code ? { code } : undefined }); };
  const linajes = () => calls.filter((c) => c.startsWith('/traceability/'));
  afterEach(() => vi.useRealTimers());

  it('usa la familia y muestra también la rama hermana, con una sola consulta', async () => {
    family = () => grafo('PADRE', 'MIO', 'HERMANO');
    const store = crear();
    expect((await store.loadLineage('MIO'))!.sort()).toEqual(['TT-HERMANO', 'TT-MIO', 'TT-PADRE']);
    expect(linajes()).toEqual(['/traceability/batches/MIO/family']);
  });

  it.each([404, 500, 0])('si responde %s cae al linaje actual y no insiste durante unos minutos', async (status) => {
    family = error(status);
    const store = crear();
    expect((await store.loadLineage('MIO'))!.sort()).toEqual(['TT-MIO', 'TT-PADRE']);
    await store.loadLineage('MIO');
    expect(linajes()).toEqual(['/traceability/batches/MIO/family', '/traceability/batches/MIO/lineage', '/traceability/batches/MIO/lineage']);
  });

  it('un lote que aún no llegó a Trazabilidad no desactiva la consulta de familia', async () => {
    family = error(404, 'BATCH_NOT_FOUND');
    const store = crear();
    await store.loadLineage('MIO');
    await store.loadLineage('MIO');
    expect(linajes().filter((c) => c.endsWith('/family'))).toHaveLength(2);
  });

  it('con el límite de peticiones agotado no gasta otra consulta', async () => {
    family = error(429);
    const store = crear();
    await expect(store.loadLineage('MIO')).rejects.toBeTruthy();
    expect(linajes()).toEqual(['/traceability/batches/MIO/family']);
  });
});
