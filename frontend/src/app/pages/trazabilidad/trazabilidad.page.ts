import { errorMessage } from '../../core/api.service';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, effect, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ESTADOS_CALIDAD, FASES, Lote } from '../../core/models';
import { SessionService } from '../../core/session.service';
import { PRESUPUESTO_AUTOMATICO, PRESUPUESTO_MANUAL, StoreService } from '../../core/store.service';
import { SHARED, UiService } from '../../shared/ui';
import { SugeridoComponent } from '../../shared/sugerido.component';
import { GNode, bloques, layout, relacionados } from './genealogy';

export const REFRESCO_MS = 12_000;

type Etapa = 'Fibra' | 'Hilo' | 'Tela' | 'Prenda' | 'Otro';
// El material es texto libre: lo que no empieza por una etapa conocida no se da por prenda.
export const etapa = (l: Pick<Lote, 'material'>): Etapa =>
  /^\s*fibra\b/i.test(l.material) ? 'Fibra' : /^\s*hilo\b/i.test(l.material) ? 'Hilo'
    : /^\s*(tela|tejido)\b/i.test(l.material) ? 'Tela' : /^\s*prenda\b/i.test(l.material) ? 'Prenda' : 'Otro';

@Component({
  selector: 'app-trazabilidad',
  imports: [...SHARED, FormsModule, SugeridoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(document:visibilitychange)': 'alCambiarVisibilidad()' },
  templateUrl: './trazabilidad.page.html',
  styleUrl: './trazabilidad.page.css',
})
export class TrazabilidadPage {
  readonly store = inject(StoreService);
  readonly session = inject(SessionService);
  private readonly ui = inject(UiService);
  private readonly router = inject(Router);
  private readonly canvas = viewChild<ElementRef<HTMLElement>>('canvas');

  readonly lote = input<string>();
  readonly etapas: Etapa[] = ['Fibra', 'Hilo', 'Tela', 'Prenda', 'Otro'];
  readonly etapasVisibles = signal<Etapa[]>([...this.etapas]);
  readonly calidades = ESTADOS_CALIDAD;
  readonly fases = FASES;
  readonly calidadFiltro = signal('');
  readonly faseFiltro = signal('');
  readonly empresaFiltro = signal('');
  readonly empresasBloque = computed(() => {
    const ids = this.bloque()?.lotes ?? [];
    return [...new Set(ids.map((id) => this.store.lote(id)?.empresaId).filter((id): id is string => !!id))];
  });
  readonly query = signal('');
  readonly bloqueId = signal<string | null>(null);
  readonly selected = signal<string | null>(null);
  readonly dir = signal<'ambos' | 'atras' | 'adelante'>('ambos');
  readonly zoom = signal(0.86);

  readonly visibles = computed(() => {
    const mine = this.session.empresaId();
    if (this.session.esDueno()) return [];
    return bloques(this.store).filter((b) => b.lotes.some((id) => {
      const l = this.store.lote(id)!;
      return this.store.searchedLineageIds().includes(id) || l.empresaId === mine ||
        this.store.procesoOrigen(id)?.empresaId === mine ||
        this.store.transferenciasDe(id).some((t) => t.origenId === mine || t.destinoId === mine);
    }));
  });
  // Mientras falten relaciones, los bloques serían parciales y se fusionarían a la vista del usuario.
  readonly cargando = computed(() => !this.session.esDueno() && (this.store.loading() || this.store.genealogiaPendiente()));
  private readonly porTrazar = signal<{ id: string; aviso: boolean } | null>(null);
  // El identificador de un bloque cambia si aparece un origen nuevo: en ese caso se sigue a un lote del mismo bloque.
  private readonly ancla = signal<string | null>(null);
  readonly bloque = computed(() => this.visibles().find((b) => b.id === this.bloqueId())
    ?? this.visibles().find((b) => b.lotes.includes(this.ancla() ?? ''))
    ?? this.visibles().find((b) => b.lotes.includes(this.selected() ?? ''))
    ?? this.visibles()[0]);
  readonly L = computed(() => this.bloque() ? layout(this.store, this.bloque()!.lotes, true) : null);
  readonly idxBloque = computed(() => Math.max(0, this.visibles().findIndex((b) => b.id === this.bloque()?.id)));
  // Se busca por nombre o por código: los dos se ofrecen como sugerencia.
  readonly sugerencias = computed(() => {
    const ids = [...new Set(this.visibles().flatMap((b) => b.lotes))].sort();
    const nombres = ids.map((id) => this.store.lote(id)?.nombre).filter((n): n is string => !!n && n !== '—');
    return [...new Set([...nombres.sort(), ...ids])];
  });
  readonly selNode = computed(() => this.L()?.nodes.find((n) => n.id === this.selected()) ?? null);
  readonly selLote = computed(() => this.selNode()?.kind === 'lote' ? this.store.lote(this.selected()) : undefined);
  readonly selProceso = computed(() => this.selNode()?.kind === 'proceso' ? this.store.proceso(this.selected()) : undefined);
  readonly selControl = computed(() => this.selNode()?.kind === 'control' ? this.store.control(this.selected()) : undefined);
  readonly selDivision = computed(() => this.selNode()?.kind === 'division'
    ? this.store.divisiones().find((d) => d.id === this.selected()) : undefined);
  readonly upstream = computed(() => {
    const graph = this.L(), selected = this.selected();
    return graph && selected ? relacionados(graph, selected, 'atras') : null;
  });
  readonly hl = computed(() => {
    const L = this.L();
    const s = this.selected();
    return L && s && L.nodes.some((n) => n.id === s) ? relacionados(L, s, this.dir()) : null;
  });

  constructor() {
    this.store.reintentarLinajesFallidos();
    // Los lotes que esta empresa envió o recibió conservan su nombre: viene en el detalle de la transferencia.
    effect(() => {
      const lotes = this.bloque()?.lotes;
      if (lotes && !this.cargando()) this.store.solicitarNombres(lotes);
    });
    const reloj = setInterval(() => void this.actualizar(), REFRESCO_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(reloj));
    // Al volver a esta pantalla no se espera al siguiente ciclo.
    queueMicrotask(() => { if (this.store.actualizadoEn() && !this.store.loading()) this.alCambiarVisibilidad(); });
    effect(() => {
      if (!this.store.loading() && this.store.genealogiaPendiente())
        queueMicrotask(() => void this.store.completarGenealogia());
    });
    effect(() => {
      const pendiente = this.porTrazar();
      if (pendiente && !this.cargando())
        queueMicrotask(() => {
          this.porTrazar.set(null);
          this.ir(pendiente.id, pendiente.aviso);
        });
    });
    effect(() => {
      const blocks = this.visibles();
      if (!this.cargando() && !this.lote() && !this.porTrazar() && !this.bloqueId() && blocks.length) {
        const id = [...blocks].sort((a, b) => b.lotes.length - a.lotes.length)[0].id;
        this.fijar(id);
        queueMicrotask(() => void this.setBloque(id));
      }
    });
    effect(() => {
      const id = this.lote();
      if (id) queueMicrotask(async () => {
        try { await this.store.searchLineages(id); this.ir(id, false); } catch (error) { this.ui.toast(errorMessage(error), true); }
      });
    });
  }

  private fijar(id: string) {
    this.bloqueId.set(id);
    const bloque = this.visibles().find((b) => b.id === id);
    this.ancla.set(bloque?.raices[0] ?? bloque?.lotes[0] ?? null);
  }
  /** Refresco suave: actualiza el bloque en su sitio, sin indicador de carga. */
  async actualizar(manual = false) {
    if (this.session.esDueno() || this.cargando()) return;
    if (!manual && document.hidden) return;
    const hecho = await this.store.refrescarGenealogia(this.bloque()?.lotes ?? [], this.selected(), manual ? PRESUPUESTO_MANUAL : PRESUPUESTO_AUTOMATICO);
    if (manual && !hecho) this.ui.toast('No se pudo actualizar ahora. Espera unos segundos y vuelve a intentarlo.', true);
  }
  alCambiarVisibilidad() {
    if (!document.hidden && Date.now() - this.store.actualizadoEn() >= REFRESCO_MS) void this.actualizar();
  }

  limpiarFiltros() {
    this.etapasVisibles.set([...this.etapas]);
    this.calidadFiltro.set('');
    this.faseFiltro.set('');
    this.empresaFiltro.set('');
    this.zoom.set(0.86);
    this.dir.set('ambos');
  }
  filtrarEtapa(e: Etapa) {
    this.etapasVisibles.update((current) => current.includes(e) ? current.filter((x) => x !== e) : [...current, e]);
  }
  moverBloque(d: number) {
    const b = this.visibles()[this.idxBloque() + d];
    if (b) this.setBloque(b.id);
  }
  async setBloque(id: string) {
    const block = this.visibles().find(b => b.id === id);
    const root = block?.lotes.filter(code => this.store.lote(code)?.empresaId === this.session.empresaId()).sort((a, b) => this.store.ancestros(a).size - this.store.ancestros(b).size || this.store.hijos(b).length - this.store.hijos(a).length)[0];
    if (root) { try { await this.store.loadLineage(root); id = this.visibles().find(b => b.lotes.includes(root))?.id ?? id; } catch (error) { this.ui.toast(errorMessage(error), true); } }
    this.fijar(id);
    this.selected.set(null);
    this.dir.set('ambos');
    this.empresaFiltro.set('');
    this.canvas()?.nativeElement.scrollTo({ left: 0, top: 0 });
  }
  async buscar() {
    const query = this.query().trim();
    if (!query) return;
    try {
      const ids = await this.store.searchLineages(query);
      if (ids.length) this.ir(ids[0]);
      else this.ui.toast('No se encontraron lotes con ese nombre o identificador.', true);
    } catch (error) { this.ui.toast(errorMessage(error), true); }
  }
  ir(id: string, aviso = true) {
    if (this.cargando()) {
      this.porTrazar.set({ id, aviso });
      return;
    }
    const b = this.visibles().find((x) => x.lotes.includes(id));
    if (!b) {
      if (aviso) this.ui.toast('El lote no pertenece a una genealogía visible.', true);
      return;
    }
    this.fijar(b.id);
    this.ancla.set(id);
    this.selected.set(id);
    this.dir.set('ambos');
    this.query.set(id);
    const l = this.store.lote(id);
    if (l && !this.etapasVisibles().includes(etapa(l))) {
      this.etapasVisibles.update((old) => [...old, etapa(l)]);
    }
    setTimeout(() => {
      const c = this.canvas()?.nativeElement;
      const el = c?.querySelector<HTMLElement>(`[data-node="${id}"]`);
      if (!c || !el) return;
      const r = el.getBoundingClientRect();
      const outer = c.getBoundingClientRect();
      c.scrollTo({
        left: c.scrollLeft + r.left - outer.left - c.clientWidth / 2 + r.width / 2,
        top: c.scrollTop + r.top - outer.top - c.clientHeight / 2 + r.height / 2,
        behavior: 'smooth',
      });
    }, 40);
  }
  select(id: string) {
    this.selected.set(this.selected() === id ? null : id);
    this.dir.set('ambos');
  }
  trace(d: 'ambos' | 'atras' | 'adelante') {
    this.dir.set(d);
  }
  dim(n: GNode) {
    const hl = this.hl();
    const l = n.kind === 'lote' ? this.loteDe(n) : undefined;
    const filtrado = !!l && (
      !this.etapasVisibles().includes(etapa(l)) ||
      (!!this.calidadFiltro() && l.calidad !== this.calidadFiltro()) ||
      (!!this.faseFiltro() && l.fase !== this.faseFiltro()) ||
      (!!this.empresaFiltro() && l.empresaId !== this.empresaFiltro())
    );
    return filtrado || !!(hl && !hl.has(n.id));
  }
  edgeState(from: string, to: string) {
    const hl = this.hl();
    if (!hl) return '';
    if (!hl.has(from) || !hl.has(to)) return 'dim';
    return this.upstream()?.has(from) && this.upstream()?.has(to) ? 'hl ancestor' : 'hl descendant';
  }
  tonoQ(c: string) {
    return c === 'Conforme' ? 'ok' : c === 'Con falla' ? 'fail' : c === 'Posible falla derivada' ? 'derived' : c === 'Por reevaluar' ? 'warn' : 'none';
  }
  loteDe(n: GNode) { return this.store.lote(n.id)!; }
  procesoDe(n: GNode) { return this.store.proceso(n.id)!; }
  controlDe(n: GNode) { return this.store.control(n.id)!; }
  etapaDe(l: Lote) { return etapa(l); }
  resultado(id: string) {
    const c = this.store.control(id)!;
    return c.fin ? this.store.resultadoControl(c) : 'En curso';
  }
  verDetalle() {
    const n = this.selNode();
    if (!n || !this.store.puedeVerPrivado(n.empresaId)) return;
    if (n.kind === 'lote') this.router.navigate(['/lotes', n.id]);
    if (n.kind === 'proceso') this.router.navigate(['/procesos', n.id]);
    if (n.kind === 'control') this.router.navigate(['/calidad', n.id]);
  }
}
