import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { ApiService } from '../core/api.service';
import { StoreService } from '../core/store.service';
import { fakeIndexedDB } from '../testing/fake-indexeddb';
import { AccionesFallaComponent, MOTIVO_DERIVADA } from './acciones-falla.component';
import { UiService } from './ui';

class FakeApi {
  readonly calls: string[] = [];
  async request<T>(method: string, path: string): Promise<T> {
    this.calls.push(method + ' ' + path);
    throw new Error('sin respuesta de prueba: ' + path);
  }
  async all<T>(path: string): Promise<T[]> { this.calls.push('ALL ' + path); return []; }
}

const lote = (calidad: string, extra: Record<string, unknown> = {}) => ({
  id: 'TT-1', qr: 'QR', origen: 'Ica', material: 'Hilo', nombre: 'Rama Andina', composicion: [], cantidadKg: 30,
  caracteristicasRecepcion: '', empresaId: 'c1', fase: 'Disponible', calidad, fechaRegistro: '2026-01-02T10:00:00Z',
  productoFinal: false, evidencias: [], ...extra,
}) as never;
const falla = { id: 'f1', loteId: 'TT-1', empresaId: 'c1', controlId: 'k1', fecha: '2026-01-03T10:00:00Z', evidencias: [] } as never;
const control = (status: string, fin?: string) =>
  ({ id: 'k1', loteId: 'TT-1', empresaId: 'c1', tipo: 'Evaluación', inicio: '2026-01-02T10:00:00Z', fin, status, pruebas: [], evidencias: [] }) as never;

describe('Puntos 0/1: acciones ante una falla', () => {
  afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); });

  async function montar(role = 'COMPANY_ADMIN') {
    vi.stubGlobal('indexedDB', fakeIndexedDB());
    sessionStorage.clear();
    sessionStorage.setItem('trazatex.auth', JSON.stringify({
      token: 'unit-test-token', tokenType: 'Bearer', expiresAt: new Date(Date.now() + 3600000).toISOString(),
      user: { id: 'u1', companyId: 'c1', email: 'a@example.test', firstName: 'Ana', lastName: 'Pérez', position: 'Calidad', role, status: 'ACTIVE', createdAt: '2026-01-01T00:00:00Z' },
    }));
    const api = new FakeApi();
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: ApiService, useValue: api }] });
    const store = TestBed.inject(StoreService);
    TestBed.tick();
    await vi.waitFor(() => expect(api.calls).toContain('ALL /transfers/recipients'));
    await vi.waitFor(() => expect(store.loading()).toBe(false));
    const navegar = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true);
    const fixture = TestBed.createComponent(AccionesFallaComponent);
    fixture.componentRef.setInput('loteId', 'TT-1');
    const pintar = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
    const boton = (texto: string) => [...fixture.nativeElement.querySelectorAll('button')]
      .find((b: HTMLButtonElement) => b.textContent!.trim() === texto) as HTMLButtonElement | undefined;
    return { store, fixture, pintar, boton, navegar, texto: () => fixture.nativeElement.textContent as string };
  }

  it('posible falla derivada sin control: «Evaluar» abre el control del lote y «Descartar» explica por qué no', async () => {
    const { store, fixture, pintar, boton, navegar, texto } = await montar();
    store.lotes.set([lote('Posible falla derivada')]);
    await pintar();
    expect(boton('Evaluar')!.disabled).toBe(false);
    expect(boton('Descartar')!.disabled).toBe(true);
    expect(texto()).toContain(MOTIVO_DERIVADA);
    await fixture.componentInstance.evaluar();
    expect(navegar).toHaveBeenCalledWith(['/calidad'], { queryParams: { evaluar: 'TT-1' } });
  });

  it('lote con falla pendiente: «Reevaluar» envía la falla y «Descartar» lleva a la decisión', async () => {
    const { store, fixture, pintar, boton, navegar } = await montar();
    store.lotes.set([lote('Con falla')]);
    store.controles.set([control('FINISHED', '2026-01-03T10:00:00Z')]);
    store.fallas.set([falla]);
    await pintar();
    expect(boton('Reevaluar')!.disabled).toBe(false);
    expect(boton('Descartar')!.disabled).toBe(false);
    expect(fixture.nativeElement.querySelector('a[href="/fallas/f1"]').textContent).toContain('Ver la falla');
    vi.spyOn(TestBed.inject(UiService), 'confirm').mockResolvedValue(true);
    const enviar = vi.spyOn(store, 'enviarAReevaluacion').mockResolvedValue({ ok: true } as never);
    await fixture.componentInstance.evaluar();
    expect(enviar).toHaveBeenCalledWith('f1');
    fixture.componentInstance.descartar();
    expect(navegar).toHaveBeenCalledWith(['/fallas', 'f1'], { queryParams: { accion: 'descartar' } });
  });

  it('en reevaluación no se puede descartar y con un control activo se ofrece ir a él', async () => {
    const { store, fixture, pintar, boton, texto } = await montar();
    store.lotes.set([lote('Por reevaluar')]);
    store.controles.set([control('IN_PROGRESS')]);
    store.fallas.set([falla]);
    await pintar();
    expect(boton('Descartar')!.disabled).toBe(true);
    expect(texto()).toContain('Termina la reevaluación');
    expect(fixture.nativeElement.querySelector('a[href="/calidad/k1"]').textContent).toContain('Ir a la reevaluación');
  });

  it('el operario ve el estado y por qué no puede actuar, sin botones de decisión', async () => {
    const { store, pintar, boton, texto } = await montar('OPERATOR');
    store.lotes.set([lote('Con falla')]);
    await pintar();
    expect(boton('Ver en genealogía')).toBeDefined();
    expect(boton('Reevaluar')).toBeUndefined();
    expect(boton('Descartar')).toBeUndefined();
    expect(texto()).toContain('Solo el Administrador de Empresa');
  });

  it('un lote ya descartado deja los botones deshabilitados con el motivo', async () => {
    const { store, pintar, boton, texto } = await montar();
    store.lotes.set([lote('Con falla', { fase: 'Descartado' })]);
    await pintar();
    expect(boton('Reevaluar')!.disabled).toBe(true);
    expect(boton('Descartar')!.disabled).toBe(true);
    expect(texto()).toContain('El lote ya fue descartado.');
  });
});
