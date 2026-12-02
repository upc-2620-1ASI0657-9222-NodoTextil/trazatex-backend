import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { ApiService } from '../core/api.service';
import { StoreService } from '../core/store.service';
import { fakeIndexedDB } from '../testing/fake-indexeddb';
import { CompositionEditorComponent, DividirLoteDialog } from './lotes/lote-dialogs';
import { NotificacionesPage } from './notificaciones.page';
import { Component } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { SugeridoComponent, sugerencia } from '../shared/sugerido.component';
import { diaLocal, errorKilos } from '../shared/validaciones';

class FakeApi {
  readonly calls: string[] = [];
  async request<T>(method: string, path: string): Promise<T> {
    this.calls.push(method + ' ' + path);
    if (path === '/notifications/unread-count') return { count: 0 } as T;
    if (path.startsWith('/notifications?')) return { items: [], page: 0, size: 6, totalElements: 0, totalPages: 0 } as T;
    throw new Error('sin respuesta de prueba: ' + path);
  }
  async all<T>(path: string): Promise<T[]> { this.calls.push('ALL ' + path); return []; }
}

const lote = (id: string, empresaId: string, extra: Record<string, unknown> = {}) => ({
  id, qr: 'QR-' + id, origen: 'Ica', material: 'Hilo peinado', nombre: 'Hilo ' + id, composicion: [], cantidadKg: 30, caracteristicasRecepcion: '',
  empresaId, fase: 'Disponible', calidad: 'No revisado', fechaRegistro: '2026-01-02T10:00:00Z', productoFinal: false, evidencias: [], ...extra,
});

async function preparar(role = 'OPERATOR') {
  vi.stubGlobal('indexedDB', fakeIndexedDB());
  sessionStorage.clear();
  sessionStorage.setItem('trazatex.auth', JSON.stringify({
    token: 'unit-test-token', tokenType: 'Bearer', expiresAt: new Date(Date.now() + 3600000).toISOString(),
    user: { id: 'u1', companyId: 'c1', email: 'a@example.test', firstName: 'Ana', lastName: 'Pérez', position: 'Producción', role, status: 'ACTIVE', createdAt: '2026-01-01T00:00:00Z' },
  }));
  const api = new FakeApi();
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: ApiService, useValue: api }] });
  const store = TestBed.inject(StoreService);
  TestBed.tick();
  await vi.waitFor(() => expect(api.calls).toContain('ALL /transfers/recipients'));
  await vi.waitFor(() => expect(store.loading()).toBe(false));
  return store;
}

describe('H9: avance de la división del lote padre', () => {
  afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); });

  it('muestra «X de Y kg» y se actualiza al cambiar cada cantidad', async () => {
    await preparar();
    const fixture = TestBed.createComponent(DividirLoteDialog);
    fixture.componentRef.setInput('lote', lote('TT-1', 'c1'));
    fixture.detectChanges();
    const dialog = fixture.componentInstance;
    dialog.paso.set(1);
    dialog.setQ(0, 18);
    dialog.setQ(1, 0);
    fixture.detectChanges();
    const avance = () => (fixture.nativeElement.querySelector('[data-testid="split-progress"]') as HTMLElement).textContent!.replace(/\s+/g, ' ');
    expect(avance()).toContain('Distribuido: 18 de 30 kg');
    expect(avance()).toContain('Faltan 12 kg');
    expect(dialog.cuadra()).toBe(false);
    dialog.setQ(1, 12);
    fixture.detectChanges();
    expect(avance()).toContain('30 de 30 kg');
    expect(avance()).toContain('Cantidad completa');
    expect(dialog.cuadra()).toBe(true);
    dialog.setQ(1, 15);
    fixture.detectChanges();
    expect(avance()).toContain('Excede en 3 kg');
    expect(dialog.cuadra()).toBe(false);
  });
});

describe('Punto 8: cada hijo de una división lleva nombre propio', () => {
  afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); });

  async function abrir() {
    const store = await preparar();
    const fixture = TestBed.createComponent(DividirLoteDialog);
    fixture.componentRef.setInput('lote', lote('TT-1', 'c1'));
    fixture.detectChanges();
    const dialog = fixture.componentInstance;
    dialog.paso.set(1);
    fixture.detectChanges();
    const continuar = () => [...fixture.nativeElement.querySelectorAll('button')]
      .find((b: HTMLButtonElement) => b.textContent!.includes('Continuar')) as HTMLButtonElement;
    return { store, fixture, dialog, continuar };
  }

  it('empieza sin nombres precargados y no deja continuar hasta que todos tengan uno', async () => {
    const { fixture, dialog, continuar } = await abrir();
    expect(dialog.nombres()).toEqual(['', '']);
    dialog.add();
    expect(dialog.nombres()).toEqual(['', '', '']);
    fixture.detectChanges();
    expect(continuar().disabled).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Escribe un nombre para cada lote hijo.');
    ['Lote Norte', 'Lote Centro', 'Lote Sur'].forEach((n, i) => dialog.setNombre(i, n));
    fixture.detectChanges();
    expect(continuar().disabled).toBe(false);
  });

  it('rechaza nombres repetidos sin distinguir mayúsculas ni espacios', async () => {
    const { fixture, dialog, continuar } = await abrir();
    dialog.setNombre(0, 'Lote Norte');
    dialog.setNombre(1, ' lote norte ');
    fixture.detectChanges();
    expect(dialog.repetido(0)).toBe(true);
    expect(continuar().disabled).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('no se pueden repetir');
  });

  it('envía al servidor los nombres escritos, sin espacios sobrantes', async () => {
    const { store, dialog } = await abrir();
    const dividir = vi.spyOn(store, 'dividirLote').mockResolvedValue({ ok: false, error: 'detenido' } as never);
    dialog.setNombre(0, ' Lote Norte ');
    dialog.setNombre(1, 'Lote Sur');
    await dialog.dividir();
    expect(dividir).toHaveBeenCalledWith('TT-1', [{ nombre: 'Lote Norte', cantidadKg: 15 }, { nombre: 'Lote Sur', cantidadKg: 15 }]);
  });
});

describe('Punto 11: porcentajes de la composición', () => {
  afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); });

  async function editor() {
    await preparar();
    const fixture = TestBed.createComponent(CompositionEditorComponent);
    let filas = [{ nombre: 'Algodón', porcentaje: 100 }];
    const pintar = () => { fixture.componentRef.setInput('rows', filas); fixture.detectChanges(); };
    fixture.componentInstance.rowsChange.subscribe((r) => { filas = r; pintar(); });
    pintar();
    const c = fixture.componentInstance;
    const escribir = (i: number, ...valores: number[]) => { valores.forEach((v) => c.set(i, 'porcentaje', v)); c.terminarEdicion(); };
    return { fixture, c, escribir, porcentajes: () => filas.map((f) => f.porcentaje) };
  }

  it('las flechas van de 1 en 1 entre 1 y 100', async () => {
    const { fixture } = await editor();
    const campo = fixture.nativeElement.querySelector('input[type=number]') as HTMLInputElement;
    expect([campo.min, campo.max, campo.step]).toEqual(['1', '100', '1']);
  });

  it('reparte el resto al completar un componente vacío, también mientras se teclea', async () => {
    const { c, escribir, porcentajes } = await editor();
    c.add();
    escribir(1, 3, 30);
    expect(porcentajes()).toEqual([70, 30]);
    c.add();
    escribir(2, 2, 20);
    expect(porcentajes()).toEqual([56, 24, 20]);
  });

  it('con todos completos, cambiar uno a mano no mueve los demás (ni borrando y reescribiendo)', async () => {
    const { c, escribir, porcentajes } = await editor();
    c.add();
    escribir(1, 30);
    escribir(0, 60);
    expect(porcentajes()).toEqual([60, 30]);
    escribir(1, 0, 4, 45);
    expect(porcentajes()).toEqual([60, 45]);
    expect(c.total()).toBe(105);
  });

  it('no da por correcta una suma de 99,99 %', async () => {
    const { fixture, c, escribir } = await editor();
    c.add(); c.add();
    escribir(0, 33.33); escribir(1, 33.33); escribir(2, 33.33);
    escribir(0, 33.33); escribir(1, 33.33);
    fixture.detectChanges();
    expect(c.total()).not.toBe(100);
  });
});

@Component({
  imports: [FormsModule, SugeridoComponent],
  template: '<app-sugerido [opciones]="opciones" [(ngModel)]="valor" etiqueta="Proveedor" />',
})
class Anfitrion {
  opciones = ['Comunidad Puno', 'Cooperativa Piura'];
  valor = '';
}

describe('Punto 5: sugerencias tenues que solo se aceptan con Tab', () => {
  async function montar() {
    const fixture = TestBed.createComponent(Anfitrion);
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector('input') as HTMLInputElement;
    const escribir = async (v: string) => {
      input.dispatchEvent(new Event('focus'));
      input.value = v;
      input.setSelectionRange(v.length, v.length);
      input.dispatchEvent(new Event('input'));
      await fixture.whenStable();
    };
    const tab = async (shiftKey = false) => {
      const event = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, cancelable: true });
      input.dispatchEvent(event);
      await fixture.whenStable();
      return event;
    };
    const fantasma = () => fixture.nativeElement.querySelector('.fantasma .resto')?.getAttribute('data-texto') ?? '';
    return { fixture, input, escribir, tab, fantasma, host: fixture.componentInstance };
  }

  it('muestra la continuación sin cambiar el valor y la acepta con Tab', async () => {
    const { input, escribir, tab, fantasma, host } = await montar();
    await escribir('comu');
    expect(fantasma()).toBe('nidad Puno');
    expect(host.valor).toBe('comu');
    const evento = await tab();
    expect(evento.defaultPrevented).toBe(true);
    expect(host.valor).toBe('Comunidad Puno');
    expect(input.value).toBe('Comunidad Puno');
    expect((await tab()).defaultPrevented).toBe(false);
  });

  it('nunca completa al salir del campo, con Mayús+Tab ni con el campo vacío', async () => {
    const { input, escribir, tab, fantasma, host } = await montar();
    await escribir('');
    expect(fantasma()).toBe('');
    expect((await tab()).defaultPrevented).toBe(false);
    await escribir('Coop');
    expect((await tab(true)).defaultPrevented).toBe(false);
    input.dispatchEvent(new Event('blur'));
    expect(host.valor).toBe('Coop');
  });

  it('ignora tildes y mayúsculas al buscar la continuación', () => {
    expect(sugerencia('algodon p', ['Algodón Pima'])).toBe('Algodón Pima');
    expect(sugerencia('Lana', ['Lana'])).toBe('');
  });
});

describe('Punto 5: pesos y fechas', () => {
  it('exige al menos 0,1 kg y respeta los 3 decimales del backend', () => {
    expect(errorKilos(0.1)).toBe('');
    expect(errorKilos(33.334)).toBe('');
    expect(errorKilos(0.01)).toContain('0,1');
    expect(errorKilos(0)).toContain('0,1');
    expect(errorKilos(null)).toContain('0,1');
    expect(errorKilos(1.2345)).toContain('3 decimales');
  });

  it('da la fecha local en el formato de los campos date', () => {
    expect(diaLocal(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
  });
});

describe('Punto 5: reparto inicial de la división', () => {
  afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); });

  it('propone cantidades en pasos de 0,1 kg que suman el total del padre', async () => {
    await preparar();
    const fixture = TestBed.createComponent(DividirLoteDialog);
    fixture.componentRef.setInput('lote', lote('TT-1', 'c1', { cantidadKg: 100 }));
    fixture.detectChanges();
    fixture.componentInstance.add();
    expect(fixture.componentInstance.hijos()).toEqual([33.4, 33.3, 33.3]);
    expect(fixture.componentInstance.cuadra()).toBe(true);
  });
});

describe('Punto 9: nombre antes que código', () => {
  afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); });

  it('usa el nombre propio o el del detalle de transferencia, y solo si no puede conocerlo deja el código', async () => {
    const store = await preparar();
    store.lotes.set([lote('TT-1', 'c1', { nombre: 'Lote Sur' }) as never, lote('TT-2', 'c2', { nombre: 'Ajeno' }) as never]);
    expect(store.etiquetaLote('TT-1')).toBe('Lote Sur');
    expect(store.etiquetaLote('TT-2')).toBe('Lote TT-2');
    store.transferSummaries.set({ 'TT-2': { name: 'Lote Norte', quantityKg: 1, materialType: 'Fibra' } });
    expect(store.etiquetaLote('TT-2')).toBe('Lote Norte');
  });
});

describe('H8: motivo concreto del bloqueo', () => {
  afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); });

  it('nombra la transformación que usa el lote y la empresa destino de la transferencia', async () => {
    const store = await preparar();
    store.empresas.set([{ id: 'c2', razonSocial: 'Tejidos Andinos', ruc: '', actividades: [], estado: 'Activa', correoPrimerAdmin: '' }]);
    store.lotes.set([lote('TT-1', 'c1', { fase: 'En transformación' }) as never, lote('TT-2', 'c1', { fase: 'En transferencia' }) as never]);
    store.procesos.set([{ id: 'p1', operarioId: 'u1', empresaId: 'c1', entradas: [{ loteId: 'TT-1', cantidadKg: 30 }], tipo: 'Tejido', maquinariaId: 'M1', inicio: '2026-01-03T10:00:00Z', salidasIds: [], evidencias: [] }]);
    store.transferencias.set([{ id: 't1', origenId: 'c1', destinoId: 'c2', lotesIds: ['TT-2'], operarioId: 'u1', inicio: '2026-01-03T10:00:00Z', estado: 'Pendiente' }]);
    expect(store.disponibilidad(store.lote('TT-1')!).motivo).toBe('Es entrada de la transformación «Tejido de hilo peinado», que aún no se finaliza.');
    expect(store.disponibilidad(store.lote('TT-2')!).motivo).toBe('Transferencia a Tejidos Andinos pendiente de aceptación.');
  });
});

describe('H1: notificaciones con quién, qué y sobre qué', () => {
  afterEach(() => { sessionStorage.clear(); vi.unstubAllGlobals(); });

  it('una transferencia entrante nombra a la empresa de origen y sus lotes, sin datos del operario', async () => {
    const store = await preparar('COMPANY_ADMIN');
    store.empresas.set([{ id: 'c2', razonSocial: 'Hilandería Norte', ruc: '', actividades: [], estado: 'Activa', correoPrimerAdmin: '' }]);
    const page = TestBed.createComponent(NotificacionesPage).componentInstance;
    const r = page.resumen({
      id: 'n1', tipo: 'Transferencia entrante', titulo: 'Transferencia pendiente de aceptación', descripcion: '', fecha: new Date().toISOString(),
      leida: false, para: 'Administrador de Empresa', datos: { transferId: 't9', fromCompanyId: 'c2', toCompanyId: 'c1', batchIds: ['TT-7', 'TT-8', 'TT-9'] },
      entidad: { tipo: 'transferencia', id: 't9' },
    });
    expect(r.actor).toBe('Hilandería Norte');
    expect(r.accion).toBe('envió a tu empresa una transferencia con');
    // Sin nombres todavía no se muestran códigos: solo cuántos lotes son.
    expect(r.objeto).toBe('3 lotes');
    store.transferSummaries.set({
      'TT-7': { name: 'Lote Norte', quantityKg: 1, materialType: 'Fibra' },
      'TT-8': { name: 'Lote Centro', quantityKg: 1, materialType: 'Fibra' },
    });
    const conNombres = page.resumen({
      id: 'n1', tipo: 'Transferencia entrante', titulo: '', descripcion: '', fecha: new Date().toISOString(),
      leida: false, para: 'Administrador de Empresa', datos: { transferId: 't9', fromCompanyId: 'c2', batchIds: ['TT-7', 'TT-8', 'TT-9'] },
      entidad: { tipo: 'transferencia', id: 't9' },
    });
    expect(conNombres.objeto).toBe('3 lotes: Lote Norte, Lote Centro y 1 más');
    expect(page.iniciales(r.actor)).toBe('HN');
  });

  it('una posible falla derivada la atribuye a Trazabilidad y nombra el lote propio', async () => {
    const store = await preparar('COMPANY_ADMIN');
    store.lotes.set([lote('TT-1', 'c1') as never]);
    const page = TestBed.createComponent(NotificacionesPage).componentInstance;
    const r = page.resumen({
      id: 'n2', tipo: 'Posible falla derivada', titulo: '', descripcion: '', fecha: new Date().toISOString(), leida: false,
      para: 'Administrador de Empresa', datos: { batchIds: ['b1', 'b2'] }, entidad: { tipo: 'lote', id: 'TT-1' },
    });
    expect(r.actor).toBe('Trazabilidad');
    expect(r.objeto).toBe('Hilo TT-1 y 1 más');
  });

  it('el tiempo es relativo', async () => {
    await preparar();
    const page = TestBed.createComponent(NotificacionesPage).componentInstance;
    expect(page.hace(new Date(Date.now() - 5 * 60000).toISOString())).toBe('hace 5 min');
    expect(page.hace(new Date(Date.now() - 26 * 3600000).toISOString())).toBe('ayer');
  });
});
