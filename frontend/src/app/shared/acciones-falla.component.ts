import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { SessionService } from '../core/session.service';
import { StoreService } from '../core/store.service';
import { SHARED, UiService } from './ui';

export const CALIDAD_BLOQUEADA: readonly string[] = ['Con falla', 'Por reevaluar', 'Posible falla derivada'];
export const MOTIVO_DERIVADA = 'Primero evalúalo; si el control sale con falla podrás descartarlo';

/**
 * Qué se puede hacer con un lote afectado por una falla. Solo refleja las reglas del backend:
 * reevaluar y descartar exigen una falla propia en un lote «Con falla».
 */
@Component({
  selector: 'app-acciones-falla',
  imports: [...SHARED, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (lote(); as l) {
      <section class="acciones-falla" aria-label="Acciones ante la falla">
        <p class="situacion"><app-icon name="failure" /><span><b>{{ situacion().titulo }}.</b> {{ situacion().texto }}</span></p>
        <div class="botones">
          <app-action cls="btn--ghost" icon="trace" (run)="genealogia()">Ver en genealogía</app-action>
          @if (gestiona()) {
            @if (control(); as c) {
              <a class="btn btn--primary" [routerLink]="['/calidad', c.id]">{{ etiqueta() === 'Evaluar' ? 'Ir a la evaluación' : 'Ir a la reevaluación' }}</a>
            } @else {
              <app-action cls="btn--primary" icon="quality" [reason]="motivoEvaluar()" (run)="evaluar()">{{ etiqueta() }}</app-action>
            }
            <app-action cls="btn--danger" icon="x" [reason]="motivoDescartar()" (run)="descartar()">Descartar</app-action>
          }
          @if (!enlaceFallas() && session.esAdmin() && falla(); as f) {
            <a class="btn btn--bare" [routerLink]="['/fallas', f.id]">Ver la falla</a>
          }
          @if (enlaceFallas() && session.esAdmin()) {
            <a class="btn btn--bare" routerLink="/fallas">Ir al apartado de fallas</a>
          }
        </div>
        @if (!gestiona()) {
          <p class="small" data-testid="sin-permiso">{{ sinPermiso() }}</p>
        }
      </section>
    }
  `,
  styles: `
    :host { display: block; }
    .acciones-falla { display: grid; gap: .75rem; padding: .9rem 1.1rem; margin-bottom: 1rem; background: var(--carmine-paper); border-left: 4px solid var(--carmine); }
    .situacion { display: flex; gap: .6rem; align-items: flex-start; margin: 0; }
    .botones { display: flex; flex-wrap: wrap; gap: .6rem; align-items: flex-start; }
    .small { margin: 0; }
  `,
})
export class AccionesFallaComponent {
  readonly store = inject(StoreService);
  readonly session = inject(SessionService);
  private readonly router = inject(Router);
  private readonly ui = inject(UiService);

  readonly loteId = input.required<string>();
  readonly enlaceFallas = input(false);

  readonly lote = computed(() => this.store.lote(this.loteId()));
  readonly gestiona = computed(() => this.session.esAdmin() && this.store.esPropio(this.lote()));
  readonly falla = computed(() => this.store.fallaAbiertaDe(this.loteId()));
  readonly control = computed(() => this.store.controlActivo(this.loteId()));
  readonly etiqueta = computed(() => {
    const calidad = this.lote()?.calidad;
    const evaluado = this.store.controlesDe(this.loteId()).some((c) => c.status === 'FINISHED' || !!c.fin);
    return evaluado || calidad === 'Con falla' || calidad === 'Por reevaluar' ? 'Reevaluar' : 'Evaluar';
  });

  readonly situacion = computed(() => {
    const l = this.lote()!;
    if (l.fase === 'Descartado') return { titulo: 'Lote descartado', texto: 'Quedó como lote histórico; no admite más decisiones.' };
    switch (l.calidad) {
      case 'Con falla': return { titulo: 'Lote con falla', texto: 'Está bloqueado hasta decidir: reevaluar o descartar.' };
      case 'Por reevaluar': return { titulo: 'En reevaluación', texto: 'Sigue bloqueado hasta finalizar el nuevo control.' };
      case 'Posible falla derivada':
        return { titulo: 'Posible falla derivada', texto: 'Una falla de su genealogía podría afectarlo. Bloqueo preventivo.' };
      default: return { titulo: 'Calidad: ' + l.calidad, texto: 'Este lote ya no espera una decisión por falla.' };
    }
  });

  readonly motivoEvaluar = computed(() => {
    const l = this.lote()!;
    if (l.fase === 'Descartado') return 'El lote ya fue descartado.';
    if (l.calidad === 'Con falla') {
      const falla = this.falla();
      if (!falla) return 'Consultando la falla del lote.';
      return falla.discardPending ? 'El descarte está en proceso.' : null;
    }
    const permitido = this.store.puedeIniciarControl(l);
    return permitido.ok ? null : permitido.motivo;
  });

  readonly motivoDescartar = computed(() => {
    const l = this.lote()!;
    if (l.fase === 'Descartado') return 'El lote ya fue descartado.';
    switch (l.calidad) {
      case 'Con falla': {
        const falla = this.falla();
        if (!falla) return 'Consultando la falla del lote.';
        return falla.discardPending ? 'El descarte está en proceso.' : null;
      }
      case 'Por reevaluar': return 'Termina la reevaluación: si vuelve a salir con falla podrás descartarlo.';
      case 'Posible falla derivada': return MOTIVO_DERIVADA;
      default: return 'Solo se descarta un lote con falla.';
    }
  });

  readonly sinPermiso = computed(() => {
    const l = this.lote()!;
    return this.store.esPropio(l)
      ? 'Solo el Administrador de Empresa puede evaluar, reevaluar o descartar. Mientras dure el bloqueo, el lote no se divide, transforma ni transfiere.'
      : 'El lote pertenece a ' + this.store.nombreEmpresa(l.empresaId) + ': solo su Administrador puede actuar sobre él.';
  });

  genealogia() {
    void this.router.navigate(['/trazabilidad'], { queryParams: { lote: this.loteId() } });
  }

  async evaluar() {
    if (this.lote()!.calidad !== 'Con falla') {
      void this.router.navigate(['/calidad'], { queryParams: { evaluar: this.loteId() } });
      return;
    }
    if (!(await this.ui.confirm('¿Enviar el lote a reevaluación? Seguirá bloqueado hasta finalizar el nuevo control.'))) return;
    const result = await this.store.enviarAReevaluacion(this.falla()!.id);
    if (result.ok) this.ui.toast('Lote enviado a reevaluación. Cuando figure «Por reevaluar», inicia el control.');
  }

  descartar() {
    void this.router.navigate(['/fallas', this.falla()!.id], { queryParams: { accion: 'descartar' } });
  }
}
