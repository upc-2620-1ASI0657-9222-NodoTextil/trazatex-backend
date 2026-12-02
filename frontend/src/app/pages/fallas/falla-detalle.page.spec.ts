import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { ApiService } from '../../core/api.service';
import { StoreService } from '../../core/store.service';
import { UiService } from '../../shared/ui';
import { fakeIndexedDB } from '../../testing/fake-indexeddb';
import { FallaDetallePage } from './falla-detalle.page';

class FakeApi {
  readonly calls: string[] = [];
  async request<T>(method: string, path: string): Promise<T> { this.calls.push(method + ' ' + path); throw new Error('sin respuesta de prueba: ' + path); }
  async all<T>(path: string): Promise<T[]> { this.calls.push('ALL ' + path); return []; }
}

describe('Enviar a reevaluación no exige datos (FE-M12, US26 esc. 2)', () => {
  async function preparar(accion?: string, registro: Record<string, unknown> = {}) {
    vi.stubGlobal('indexedDB', fakeIndexedDB());
    sessionStorage.clear();
    sessionStorage.setItem('trazatex.auth', JSON.stringify({
      token: 'unit-test-token', tokenType: 'Bearer', expiresAt: new Date(Date.now() + 3600000).toISOString(),
      user: { id: 'u1', companyId: 'c1', email: 'a@example.test', firstName: 'Ana', lastName: 'Pérez', position: 'Admin', role: 'COMPANY_ADMIN', status: 'ACTIVE', createdAt: '2026-01-01T00:00:00Z' },
    }));
    const api = new FakeApi();
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: ApiService, useValue: api }] });
    const store = TestBed.inject(StoreService);
    TestBed.tick();
    await vi.waitFor(() => expect(api.calls).toContain('ALL /transfers/recipients'));
    await vi.waitFor(() => expect(store.loading()).toBe(false));
    store.lotes.set([{ id: 'TT-1', empresaId: 'c1', nombre: 'Algodón', material: 'Algodón', cantidadKg: 100 } as never]);
    store.controles.set([{ id: 'ctrl-1', loteId: 'TT-1', empresaId: 'c1', tipo: 'Evaluación', status: 'FINISHED', fin: '2026-01-03T10:00:00Z', inicio: '2026-01-02T10:00:00Z', pruebas: [], evidencias: [] } as never]);
    store.fallas.set([{ id: 'f1', loteId: 'TT-1', controlId: 'ctrl-1', empresaId: 'c1', fecha: '2026-01-02T10:00:00Z', evidencias: [], ...registro } as never]);
    if (accion) store.lotes.update((lotes) => lotes.map((l) => ({ ...l, calidad: 'Con falla', fase: 'Disponible' } as never)));
    const ui = TestBed.inject(UiService);
    const confirm = vi.spyOn(ui, 'confirm').mockResolvedValue(true);
    vi.spyOn(ui, 'toast').mockImplementation(() => undefined);
    const reevaluar = vi.spyOn(store, 'enviarAReevaluacion').mockResolvedValue({ ok: true } as never);
    const actualizar = vi.spyOn(store, 'actualizarFalla').mockResolvedValue({ ok: true } as never);
    const fixture = TestBed.createComponent(FallaDetallePage);
    fixture.componentRef.setInput('id', 'f1');
    if (accion) fixture.componentRef.setInput('accion', accion);
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { page: fixture.componentInstance, confirm, reevaluar, actualizar, el: fixture.nativeElement as HTMLElement };
  }
  afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); });

  it('sin escribir nada reevalúa de inmediato, sin guardar ni exigir causa o cantidad', async () => {
    const { page, reevaluar, actualizar, confirm } = await preparar();
    await page.reevaluar();
    expect(reevaluar).toHaveBeenCalledWith('f1');
    expect(actualizar).not.toHaveBeenCalled();
    expect(confirm.mock.calls[0][0]).not.toContain('sin guardarlos');
  });

  it('con datos a medias (solo observaciones) reevalúa igual, avisando de que esos datos no se guardan', async () => {
    const { page, reevaluar, actualizar, confirm } = await preparar();
    page.observaciones = 'Revisar el telar 3';
    await page.reevaluar();
    expect(confirm.mock.calls[0][0]).toContain('sin guardarlos');
    expect(reevaluar).toHaveBeenCalledWith('f1');
    expect(actualizar).not.toHaveBeenCalled();
  });

  it('si la persona no acepta ese aviso, no se reevalúa', async () => {
    const { page, reevaluar, confirm } = await preparar();
    confirm.mockResolvedValue(false);
    page.causa = 'Tensión';
    await page.reevaluar();
    expect(reevaluar).not.toHaveBeenCalled();
  });

  it('con el registro completo lo guarda primero y luego reevalúa', async () => {
    const { page, reevaluar, actualizar } = await preparar();
    page.causa = 'Tensión excesiva';
    page.cantidad = 20;
    await page.reevaluar();
    expect(actualizar).toHaveBeenCalledTimes(1);
    expect(reevaluar).toHaveBeenCalledWith('f1');
  });

  it('una cantidad escrita pero imposible (mayor que el lote) sí detiene la reevaluación y lo dice', async () => {
    const { page, reevaluar } = await preparar();
    page.causa = 'Tensión';
    page.cantidad = 500;
    await page.reevaluar();
    expect(reevaluar).not.toHaveBeenCalled();
    expect(page.error()).toContain('entre 0,1 y 100 kg');
  });

  it('«Descartar» desde el lote sin causa registrada explica qué falta y abre el registro', async () => {
    const { page, el } = await preparar('descartar');
    expect(page.confirmarDescarte()).toBe(false);
    expect(el.textContent).toContain('Para descartar, registra primero la causa');
    expect(el.textContent).toContain('Cantidad afectada (kg)');
  });

  it('«Descartar» desde el lote con el registro completo pide la confirmación, sin descartar solo', async () => {
    const { page } = await preparar('descartar', { causa: 'Humedad alta', cantidadAfectadaKg: 10 });
    expect(page.confirmarDescarte()).toBe(true);
  });

  it('muestra el código de falla etiquetado en una línea que el tema no oculta', async () => {
    const { el } = await preparar();
    const linea = [...el.querySelectorAll('.falla-meta')].map((p) => p.textContent).join(' ');
    expect(linea).toContain('Código de falla:');
    expect(el.querySelector('.page-lead')).toBeNull();
  });
});
