import { formDraft } from '../../shared/form-draft.directive';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Componente, Evidencia, Lote, MATERIALES, TipoMaterial } from '../../core/models';
import { StoreService, ahora } from '../../core/store.service';
import { DENSITY } from '../../shared/density';
import { SugeridoComponent } from '../../shared/sugerido.component';
import { diaLocal, errorKilos } from '../../shared/validaciones';
import { SHARED, UiService } from '../../shared/ui';

@Component({
  selector: 'app-composition-editor',
  imports: [...SHARED, FormsModule, SugeridoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="ce">
      @for (c of rows(); track $index; let i = $index) {
        <div class="ce-row">
          <app-sugerido
            [opciones]="sugerencias()" [maxlength]="80"
            [ngModel]="c.nombre"
            (ngModelChange)="set(i, 'nombre', $event)"
            placeholder="Componente (p. ej. Algodón Pima)"
            [etiqueta]="'Componente ' + (i + 1)"
          />
          <div class="pct">
            <input
              class="input num"
              type="number"
              min="1"
              max="100"
              step="1"
              [ngModel]="c.porcentaje || null"
              (ngModelChange)="set(i, 'porcentaje', +$event)"
              (blur)="terminarEdicion()"
              [attr.aria-label]="'Porcentaje ' + (i + 1)"
            />
            <span>%</span>
          </div>
          <button
            class="x"
            type="button"
            (click)="remove(i)"
            [disabled]="rows().length === 1"
            aria-label="Quitar componente"
          >
            <app-icon name="x" [size]="16" />
          </button>
        </div>
      }
      <div class="sum-line" [class.ok]="total() === 100" [class.bad]="total() !== 100">
        <button class="btn btn--bare btn--sm" type="button" (click)="add()">
          <app-icon name="plus" [size]="14" /> Agregar componente
        </button>
        <span
          >Total <b class="num">{{ total() }} %</b>
          {{ total() === 100 ? '/ correcto' : '/ debe ser 100 %' }}</span
        >
      </div>
    </div>
  `,
  styles: `
    .ce {
      display: grid;
      gap: 0.4rem;
    }
    .ce-row {
      display: grid;
      grid-template-columns: 1fr 7rem 2rem;
      gap: 0.4rem;
      align-items: center;
    }
    .pct {
      display: flex;
      align-items: center;
      gap: 0.3rem;
    }
  `,
})
export class CompositionEditorComponent {
  private readonly store = inject(StoreService);
  readonly sugerencias = computed(() =>
    [
      ...new Set([
        'Algodón Pima',
        'Algodón',
        'Alpaca',
        'Lana',
        'Poliéster',
        'Viscosa',
        ...this.store.lotes().flatMap((l) => l.composicion.map((c) => c.nombre)),
      ]),
    ].sort(),
  );
  readonly rows = input.required<Componente[]>();
  readonly rowsChange = output<Componente[]>();
  readonly total = computed(
    () => Math.round(this.rows().reduce((s, c) => s + (+c.porcentaje || 0), 0) * 100) / 100,
  );
  // El reparto del resto es solo una ayuda inicial: se decide al empezar a escribir en un campo,
  // según si ya tenía porcentaje. Corregir a mano un valor existente no mueve los demás.
  private edicion: { fila: number; ayuda: boolean } | null = null;
  terminarEdicion() {
    this.edicion = null;
  }
  set(i: number, k: keyof Componente, v: string | number) {
    const rows = this.rows().map(row => ({ ...row }));
    if (k === 'nombre') rows[i].nombre = String(v);
    else {
      if (this.edicion?.fila !== i) this.edicion = { fila: i, ayuda: !rows[i].porcentaje };
      const value = Math.round(Math.min(100, Math.max(0, Number(v) || 0)) * 100);
      rows[i].porcentaje = value / 100;
      if (this.edicion.ayuda) this.repartir(rows, i, value);
    }
    this.rowsChange.emit(rows);
  }
  /** Reparte el resto entre los demás en proporción a lo que tenían; en enteros si el valor escrito es entero. */
  private repartir(rows: Componente[], i: number, value: number) {
    const others = rows.map((_, index) => index).filter(index => index !== i);
    const total = others.reduce((sum, index) => sum + (Number(rows[index].porcentaje) || 0), 0);
    const unit = value % 100 === 0 ? 100 : 1;
    const target = (10000 - value) / unit;
    let remainder = target;
    others.forEach((index, position) => {
      const share = total > 0 ? (Number(rows[index].porcentaje) || 0) / total : 1 / others.length;
      const amount = position === others.length - 1 ? remainder : Math.min(remainder, Math.round(target * share));
      rows[index].porcentaje = (amount * unit) / 100;
      remainder -= amount;
    });
  }
  add() {
    this.edicion = null;
    this.rowsChange.emit([
      ...this.rows(),
      { nombre: '', porcentaje: 0 },
    ]);
  }
  remove(i: number) {
    this.edicion = null;
    const rows = this.rows().filter((_, j) => j !== i).map(row => ({ ...row }));
    if (rows.length === 1) rows[0].porcentaje = 100;
    this.rowsChange.emit(rows);
  }
}

@Component({
  selector: 'app-nuevo-lote',
  imports: [...SHARED, ...DENSITY, FormsModule, CompositionEditorComponent, SugeridoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    .suggested-name {
      display: flex;
      gap: 0.5rem;
      align-items: stretch;
    }
    .suggested-name .input {
      flex: 1;
      min-width: 0;
    }
    @media (max-width: 520px) {
      .suggested-name {
        flex-wrap: wrap;
      }
      .suggested-name .btn {
        width: 100%;
      }
    }
  `,
  template: `
    <app-dialog [appDraft]="draft"
      title="Registrar lote"
      eyebrow="Recepción de material"
      [wide]="true"
      (closed)="closed.emit()"
    >
      <app-stepper [steps]="pasos" [current]="paso()" />
      <div class="step-body">
        @switch (paso()) {
          @case (0) {
            <div class="form-grid">
              <label class="field span-all"
                ><span>Nombre del lote</span>
                <div class="suggested-name">
                  <input
                    class="input"
                    [ngModel]="nombre || nombreSugerido()"
                    (ngModelChange)="nombre = $event"
                    name="nombre"
                    maxlength="20"
                    [placeholder]="nombreSugerido()"
                    aria-label="Nombre del lote"
                  />
                  <button
                    class="btn btn--ghost btn--sm"
                    type="button"
                    (click)="nombre = nombreSugerido()"
                    title="Usar nombre sugerido"
                  >
                    <app-icon name="check" [size]="15" /> Sugerir
                  </button>
                </div>
                <span class="hint"
                  >El Traceability ID y el QR se generan al guardar.</span
                >
              </label>
              <label class="field">
                <span>Tipo de material</span>
                <app-sugerido
                  [opciones]="materiales()" [maxlength]="100"
                  [ngModel]="material"
                  (ngModelChange)="cambiarMaterial($event)"
                  nombre="material"
                  placeholder="p. ej. Fibra de alpaca"
                />
              </label>
              <label class="field">
                <span>Cantidad (kg)</span>
                <input
                  class="input num"
                  type="number"
                  min="0.1"
                  step="0.1"
                  [(ngModel)]="cantidad"
                  name="cantidad"
                />
              </label>
              <label class="field">
                <span>Proveedor <small class="muted">(opcional)</small></span>
                <app-sugerido
                  [opciones]="proveedoresConocidos()"
                  [(ngModel)]="proveedor"
                  nombre="proveedor"
                  placeholder="Escribe el proveedor"
                />
              </label>
              <label class="field">
                <span>Origen geográfico</span>
                <app-sugerido
                  [opciones]="origenesConocidos()"
                  [(ngModel)]="origen"
                  nombre="origen"
                  placeholder="Distrito, región"
                />
              </label>
              <label class="field span-all">
                <span>Características técnicas de recepción</span>
                <textarea
                  class="textarea"
                  [(ngModel)]="caracteristicas"
                  name="car"
                  placeholder="p. ej. longitud de fibra, micronaire, humedad"
                ></textarea>
              </label>
            </div>
          }
          @case (1) {
            <div class="field">
              <span>Composición (debe sumar 100 %)</span>
              <app-composition-editor [rows]="comp()" (rowsChange)="editarComposicion($event)" />
            </div>
            <div class="field">
              <span>Evidencia fotográfica <small class="muted">(opcional)</small></span>
              <app-evidence [items]="evidencias()" [pending]="true" [canAdd]="true" (added)="addEv($event)" (removed)="removeEv($event)" (renamed)="renameEv($event)" />
            </div>
          }
          @case (2) {
            <div class="review">
              <span class="label">Revisión</span>
              <dl class="dl">
                <dt>Nombre</dt>
                <dd>{{ nombre || nombreSugerido() }}</dd>
                <dt>Material</dt>
                <dd>{{ material }}</dd>
                <dt>Cantidad</dt>
                <dd class="num">{{ cantidad | kg }}</dd>
                <dt>Proveedor</dt>
                <dd>{{ proveedor || 'Desconocido' }}</dd>
                <dt>Origen</dt>
                <dd>{{ origen }}</dd>
                <dt>Composición</dt>
                <dd><app-composition [comp]="comp()" /></dd>
                <dt>Evidencias</dt>
                <dd class="num">{{ evidencias().length }}</dd>
              </dl>
            </div>
          }
        }
      </div>
      @if (error()) {
        <p class="err" role="alert" style="margin-top:.75rem">{{ error() }}</p>
      }
      <ng-container footer>
        @if (paso() > 0) {
          <button class="btn btn--ghost" type="button" (click)="atras()">
            <app-icon name="arrowLeft" [size]="14" /> Atrás
          </button>
        } @else {
          <button class="btn btn--ghost" type="button" (click)="closed.emit()">Cancelar</button>
        }
        @if (paso() < pasos.length - 1) {
          <button class="btn btn--primary" type="button" (click)="siguiente()">
            Continuar <app-icon name="arrowRight" [size]="14" />
          </button>
        } @else {
          <button class="btn btn--primary" type="button" [disabled]="store.saving()" (click)="guardar()">
            <app-icon name="check" [size]="16" /> {{ store.saving() ? 'Registrando…' : 'Registrar lote' }}
          </button>
        }
      </ng-container>
    </app-dialog>
  `,
})
export class NuevoLoteDialog {
  readonly store = inject(StoreService);
  private readonly ui = inject(UiService);
  private readonly router = inject(Router);
  readonly closed = output<void>();
  readonly pasos = ['Material', 'Composición y evidencia', 'Revisar y confirmar'];
  readonly paso = signal(0);
  // Primero lo que la empresa ya usó; los materiales habituales completan las sugerencias.
  readonly materiales = computed(() => [...new Set([...this.store.misLotes().map(lote => lote.material), ...MATERIALES])]);
  readonly proveedoresConocidos = computed(() =>
    [
      ...new Set(
        this.store
          .misLotes()
          .map((l) => l.proveedor)
          .filter((x): x is string => !!x),
      ),
    ].sort(),
  );
  readonly origenesConocidos = computed(() =>
    [
      ...new Set(
        this.store
          .misLotes()
          .map((l) => l.origen)
          .filter(Boolean),
      ),
    ].sort(),
  );
  nombre = '';
  material: TipoMaterial = 'Fibra de algodón Pima';
  nombreSugerido = () => this.material.replace(/^Fibra de /, '').replace(/^Hilo de /, '').slice(0, 20);
  cambiarMaterial(v: TipoMaterial) {
    this.material = v;
    // La composición se propone a partir del material solo mientras nadie la haya editado.
    const nombre = v.replace(/^Fibra de /, '').trim();
    if (!this.composicionEditada && this.comp().length === 1 && v.startsWith('Fibra de ') && nombre)
      this.comp.set([{ nombre, porcentaje: 100 }]);
  }
  private composicionEditada = false;
  editarComposicion(filas: Componente[]) {
    this.composicionEditada = true;
    this.comp.set(filas);
  }
  cantidad: number | null = null;
  proveedor = '';
  origen = '';
  caracteristicas = '';
  readonly comp = signal<Componente[]>([{ nombre: 'Algodón Pima', porcentaje: 100 }]);
  readonly evidencias = signal<Evidencia[]>([]);
  readonly error = signal('');

  private validar(p: number): string {
    if (p === 0) {
      if (!(this.nombre.trim() || this.nombreSugerido().trim()))
        return 'Indica el nombre del lote.';
      if ((this.nombre.trim() || this.nombreSugerido()).length > 20) return 'El nombre admite hasta 20 caracteres.';
      if (!this.material.trim()) return 'Indica el tipo de material.';
      if (errorKilos(this.cantidad)) return errorKilos(this.cantidad);
      if (!this.origen.trim()) return 'Indica el origen geográfico.';
      if (!this.caracteristicas.trim())
        return 'Registra las características técnicas de recepción.';
    }
    if (p === 1) {
      if (this.evidencias().some(e => !e.nombre.trim())) return 'Indica un nombre descriptivo para cada fotografía.';
      if (this.comp().some((c) => !c.nombre.trim())) return 'Cada componente necesita un nombre.';
      if (this.comp().some(c => !(c.porcentaje >= 1))) return 'Cada componente necesita al menos 1 %. Quita las fibras que no participen en la composición.';
      const t = this.comp().reduce((s, c) => s + (+c.porcentaje || 0), 0);
      if (Math.abs(t - 100) > 0.001) return 'La composición debe sumar exactamente 100 %.';
    }
    return '';
  }
  siguiente() {
    const e = this.validar(this.paso());
    this.error.set(e);
    if (!e) this.paso.update((p) => p + 1);
  }
  atras() {
    this.error.set('');
    this.paso.update((p) => p - 1);
  }
  private readonly pendingFiles = new Map<string, File>();
  removeEv(id: string) {
    const item = this.evidencias().find(e => e.id === id);
    if (item) URL.revokeObjectURL(item.url);
    this.pendingFiles.delete(id);
    this.evidencias.update(items => items.filter(e => e.id !== id));
  }
  renameEv(event: {id: string; name: string}) { this.evidencias.update(items => items.map(e => e.id === event.id ? {...e, nombre: event.name} : e)); }
  ngOnDestroy() { this.evidencias().forEach(e => URL.revokeObjectURL(e.url)); }
  addEv(f: File) {
    const id = crypto.randomUUID();
    this.pendingFiles.set(id, f);
    this.evidencias.update((e) => [
      ...e,
      { id, nombre: f.name, url: URL.createObjectURL(f), fecha: ahora() },
    ]);
  }
  readonly draft = formDraft('batch/new', () => ({ nombre: this.nombre, material: this.material, cantidad: this.cantidad,
    proveedor: this.proveedor, origen: this.origen, caracteristicas: this.caracteristicas, comp: this.comp(), paso: this.paso(),
    evidencias: this.evidencias(), files: this.pendingFiles }), value => {
    this.nombre = value.nombre; this.material = value.material; this.cantidad = value.cantidad; this.proveedor = value.proveedor;
    this.origen = value.origen; this.caracteristicas = value.caracteristicas; this.comp.set(value.comp); this.paso.set(value.paso);
    for (const [id, file] of value.files) this.pendingFiles.set(id, file);
    this.evidencias.set(value.evidencias.map(item => ({ ...item, url: URL.createObjectURL(value.files.get(item.id)!) })));
  });
  async guardar() {
    const r = await this.store.crearLote({
      nombre: this.nombre.trim() || this.nombreSugerido(),
      material: this.material.trim(),
      cantidadKg: Number(this.cantidad),
      proveedor: this.proveedor,
      origen: this.origen,
      caracteristicasRecepcion: this.caracteristicas,
      composicion: this.comp(),
      evidencias: this.evidencias(),
    });
    if (!r.ok) return this.error.set(r.error);
    let allAttached = true;
    for (const [id, source] of this.pendingFiles) {
      const file = new File([source], this.evidencias().find(e => e.id === id)?.nombre.trim() || source.name, {type: source.type});
      const upload = await this.store.agregarEvidencia('lote', r.id!, file);
      if (!upload.ok) {
        allAttached = false;
        this.ui.toast(
          'El lote se registró, pero falta adjuntar una fotografía. Conservamos el formulario para reintentar sin duplicar el lote.',
          true,
        );
      }
    }
    if (!allAttached) return this.error.set('El lote ya está registrado. Vuelve a intentar para adjuntar las fotografías pendientes.');
    await this.draft.clear();
    this.evidencias().forEach((e) => URL.revokeObjectURL(e.url));
    this.ui.toast(`Lote ${this.nombre.trim() || this.nombreSugerido()} registrado. Disponible y pendiente de revisión.`);
    this.closed.emit();
    this.router.navigate(['/lotes', r.id]);
  }
}

@Component({
  selector: 'app-dividir-lote',
  imports: [...SHARED, ...DENSITY, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-dialog [appDraft]="draft"
      [title]="'Dividir ' + lote().nombre"
      eyebrow="División de lote"
      (closed)="closed.emit()"
    >
      <app-stepper [steps]="pasos" [current]="paso()" />
      <div class="step-body">
        @switch (paso()) {
          @case (0) {
            <div class="review">
              <span class="label">Lote padre</span>
              <dl class="dl">
                <dt>Código de lote</dt>
                <dd class="id">{{ lote().id }}</dd>
                <dt>Material</dt>
                <dd>{{ lote().material }}</dd>
                <dt>Cantidad</dt>
                <dd class="num">{{ lote().cantidadKg | kg }}</dd>
                <dt>Composición</dt>
                <dd><app-composition [comp]="lote().composicion" /></dd>
              </dl>
            </div>
            <p class="muted small">
              Los hijos heredan esta composición y reciben un nuevo Traceability ID y QR.
            </p>
          }
          @case (1) {
            <div class="stack" style="gap:.45rem">
              @for (q of hijos(); track $index; let i = $index) {
                <div class="child">
                  <span class="label">Hijo {{ i + 1 }}</span>
                  <input
                    class="input"
                    [ngModel]="nombres()[i]"
                    (ngModelChange)="setNombre(i, $event)"
                    [attr.aria-label]="'Nombre hijo ' + (i + 1)"
                    [attr.aria-invalid]="repetido(i) ? 'true' : null"
                    placeholder="Nombre del lote hijo" maxlength="20" required
                  />
                  <input
                    class="input num"
                    type="number"
                    min="0.1"
                    step="0.1"
                    [ngModel]="q"
                    (ngModelChange)="setQ(i, $event)"
                    [attr.aria-label]="'Cantidad hijo ' + (i + 1)" data-correction-field
                  />
                  <span class="small">kg</span>
                  <button
                    class="x"
                    type="button"
                    (click)="remove(i)"
                    [disabled]="hijos().length <= 2"
                    aria-label="Quitar hijo"
                  >
                    <app-icon name="x" [size]="16" />
                  </button>
                </div>
              }
            </div>
            <button
              class="btn btn--bare btn--sm"
              type="button"
              style="justify-self:start"
              (click)="add()"
            >
              <app-icon name="plus" [size]="14" /> Agregar hijo
            </button>
            <div class="split-progress" [class.ok]="restante() === 0" [class.bad]="restante() < 0" role="status" aria-live="polite" data-testid="split-progress">
              <span>Distribuido: <b class="num">{{ cifra(suma()) }} de {{ cifra(lote().cantidadKg) }} kg</b></span>
              <span class="small">{{ restante() > 0 ? 'Faltan ' + cifra(restante()) + ' kg' : restante() < 0 ? 'Excede en ' + cifra(-restante()) + ' kg' : 'Cantidad completa' }}</span>
              <span class="bar" aria-hidden="true"><i [style.width.%]="avance()"></i></span>
            </div>
          }
          @case (2) {
            <div class="sum-line" [class.ok]="cuadra()" [class.bad]="!cuadra()">
              <span
                >Σ hijos <b class="num">{{ suma() | kg }}</b></span
              >
              <span>{{ cuadra() ? '=' : '≠' }}</span>
              <span
                >padre <b class="num">{{ lote().cantidadKg | kg }}</b></span
              >
            </div>
            @if (cuadra()) {
              <p class="small">
                Cantidad total validada. Se crearán <b>{{ hijos().length }}</b> lotes hijos con la
                composición del padre.
              </p>
            } @else {
              <p class="err" role="alert">
                La suma de los hijos debe ser exactamente igual al lote padre y cada hijo debe pesar
                al menos 0,1 kg.
                <button type="button" class="btn btn--ghost btn--sm" (click)="corregir()">Corregir cantidades</button>
              </p>
            }
          }
          @case (3) {
            <div class="review">
              <span class="label">Confirmación</span>
              <p>
                <b>{{ lote().nombre }}</b> pasará a <b>Dividido</b>. Hijos
                <b>Disponibles</b>:
              </p>
              <div class="chips">
                @for (q of hijos(); track $index; let i = $index) {
                  <span class="chip-id">{{ nombres()[i].trim() }} / {{ q | kg }}</span>
                }
              </div>
            </div>
          }
        }
      </div>
      @if (error()) {
        <p class="err" role="alert" style="margin-top:.6rem">{{ error() }}</p>
      }
      <ng-container footer>
        @if (paso() > 0) {
          <button class="btn btn--ghost" type="button" (click)="paso.set(paso() - 1)">
            <app-icon name="arrowLeft" [size]="14" /> Atrás
          </button>
        } @else {
          <button class="btn btn--ghost" type="button" (click)="closed.emit()">Cancelar</button>
        }
        @if (paso() < 3) {
          @if (bloqueo()) { <small class="action-reason" id="dividir-razon">{{ bloqueo() }}</small> }
          <button
            class="btn btn--primary"
            type="button"
            [disabled]="!!bloqueo()"
            [attr.aria-describedby]="bloqueo() ? 'dividir-razon' : null"
            (click)="paso.set(paso() + 1)"
          >
            Continuar <app-icon name="arrowRight" [size]="14" />
          </button>
        } @else {
          <button class="btn btn--primary" type="button" (click)="dividir()">
            <app-icon name="split" [size]="16" /> Dividir lote
          </button>
        }
      </ng-container>
    </app-dialog>
  `,
  styles: `
    .split-progress { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .25rem .75rem; margin-top: .6rem; padding: .55rem .7rem; border: 1px solid var(--hair-2); background: var(--cream-50); }
    .split-progress.ok { border-color: var(--green-600); }
    .split-progress.bad { border-color: var(--carmine); }
    .split-progress .bar { flex-basis: 100%; height: 4px; background: var(--hair); }
    .split-progress .bar i { display: block; height: 100%; background: var(--green-700); transition: width 120ms ease; }
    .split-progress.bad .bar i { background: var(--carmine); }
    .child {
      display: grid;
      grid-template-columns: 4rem minmax(8rem, 1fr) 7rem auto 2rem;
      gap: 0.5rem;
      align-items: center;
      flex-wrap: wrap;
    }
    @media (max-width: 640px) {
      .child {
        grid-template-columns: 1fr 1fr 2rem;
      }
      .child > .label {
        grid-column: 1/-1;
      }
      .child > input:first-of-type {
        grid-column: 1;
      }
    }
  `,
})
export class DividirLoteDialog {
  private readonly host: ElementRef<HTMLElement> = inject(ElementRef);
  corregir() {
    this.paso.set(1);
    setTimeout(() => this.host.nativeElement.querySelector<HTMLInputElement>('[data-correction-field]')?.focus(), 0);
  }
  private readonly router = inject(Router);
  private readonly store = inject(StoreService);
  private readonly ui = inject(UiService);
  readonly lote = input.required<Lote>();
  readonly closed = output<void>();
  readonly pasos = ['Lote padre', 'Cantidades', 'Validación', 'Confirmación'];
  readonly paso = signal(0);
  readonly hijos = signal<number[]>([0, 0]);
  readonly nombres = signal<string[]>(['', '']);
  readonly error = signal('');
  readonly suma = computed(
    () => Math.round(this.hijos().reduce((a, b) => a + (+b || 0), 0) * 1000) / 1000,
  );
  readonly restante = computed(() => Math.round((this.lote().cantidadKg - this.suma()) * 1000) / 1000);
  readonly avance = computed(() => (this.lote().cantidadKg > 0 ? Math.min(100, (this.suma() / this.lote().cantidadKg) * 100) : 0));
  cifra(v: number) { return v.toLocaleString('es-PE', { maximumFractionDigits: 3 }); }
  readonly cuadra = computed(
    () => this.suma() === this.lote().cantidadKg && this.hijos().every((h) => !errorKilos(h)),
  );
  private clave = (n: string) => n.trim().toLocaleLowerCase('es');
  repetido(i: number) {
    const propio = this.clave(this.nombres()[i] ?? '');
    return !!propio && this.nombres().some((n, j) => j !== i && this.clave(n) === propio);
  }
  readonly problemaNombres = computed(() => {
    const nombres = this.nombres();
    if (nombres.some((n) => !n.trim())) return 'Escribe un nombre para cada lote hijo.';
    if (nombres.some((n) => n.trim().length > 20)) return 'Cada nombre admite hasta 20 caracteres.';
    if (new Set(nombres.map(this.clave)).size !== nombres.length) return 'Los nombres de los hijos no se pueden repetir.';
    return '';
  });
  readonly bloqueo = computed(() => {
    if (this.paso() >= 1 && this.problemaNombres()) return this.problemaNombres();
    return this.paso() === 2 && !this.cuadra() ? 'Los kilos de los hijos deben sumar el total del lote.' : '';
  });

  ngOnInit() {
    this.distribuir(2);
  }
  setNombre(i: number, v: string) {
    this.nombres.update((ns) => ns.map((n, j) => (j === i ? v : n)));
  }
  setQ(i: number, v: number) {
    this.hijos.update((h) => h.map((x, j) => (j === i ? +v : x)));
  }
  // Reparte en pasos de 0,1 kg; si el padre tiene más decimales, el sobrante va al último hijo.
  private distribuir(count: number) {
    const gramos = Math.round(this.lote().cantidadKg * 1000);
    const decimas = Math.floor(gramos / 100);
    const base = Math.floor(decimas / count);
    const partes = Array.from({ length: count }, (_, i) => (base + (i < decimas % count ? 1 : 0)) * 100);
    partes[count - 1] += gramos - decimas * 100;
    this.hijos.set(partes.map((g) => g / 1000));
  }
  add() {
    this.nombres.update(ns => [...ns, '']);
    this.distribuir(this.hijos().length + 1);
  }
  remove(i: number) {
    this.nombres.update((ns) => ns.filter((_, j) => j !== i));
    this.distribuir(this.hijos().length - 1);
  }
  readonly draft = formDraft(() => 'batch/split/' + this.lote().id, () => ({ hijos: this.hijos(), nombres: this.nombres(), paso: this.paso() }), value => {
    this.hijos.set(value.hijos); this.nombres.set(value.nombres); this.paso.set(value.paso);
  });
  async dividir() {
    if (this.problemaNombres()) return this.error.set(this.problemaNombres());
    const nombres = this.nombres().map((n) => n.trim());
    const r = await this.store.dividirLote(
      this.lote().id,
      this.hijos().map((cantidadKg, i) => ({ nombre: nombres[i], cantidadKg })),
    );
    if (!r.ok) return this.error.set(r.error);
    await this.draft.clear();
    this.ui.toast(`${this.lote().nombre}: se crearon ${nombres.join(', ')}.`);
    this.closed.emit();
    void this.router.navigate(['/lotes']);
  }
}

@Component({
  selector: 'app-producto-final',
  imports: [...SHARED, FormsModule, SugeridoComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-dialog [appDraft]="draft"
      [title]="'Datos comerciales / ' + lote().nombre"
      eyebrow="Producto final"
      (closed)="closed.emit()"
    >
      <p class="muted small" style="margin-bottom:1rem">
        Los datos comerciales del producto final son <b>siempre privados</b> entre empresas. Puedes
        actualizarlos sin modificar su estado.
      </p>
      <div class="form-grid">
        <label class="field span-all"
          ><span>Distribuidor o comprador</span><app-sugerido [opciones]="distribuidores()" [(ngModel)]="distribuidor"
        /></label>
        <label class="field"
          ><span>Precio de venta</span
          ><input class="input num" type="number" min="0" [(ngModel)]="precio"
        /></label>
        <label class="field">
          <span>Moneda</span>
          <select class="select" [(ngModel)]="moneda">
            <option value="PEN">PEN</option>
            <option value="USD">USD</option>
          </select>
        </label>
        <label class="field"
          ><span>Fecha de salida comercial</span
          ><input class="input" type="date" [min]="registro()" [(ngModel)]="fecha"
        /></label>
        <label class="field"
          ><span>Referencia comercial</span><input class="input" [(ngModel)]="referencia"
        /></label>
      </div>
      @if (error()) {<p class="err" role="alert" style="margin-top:.6rem">{{ error() }}</p>}
      <ng-container footer>
        <button class="btn btn--ghost" type="button" (click)="closed.emit()">Cancelar</button>
        <button class="btn btn--primary" type="button" (click)="guardar()">
          <app-icon name="check" [size]="16" /> Guardar datos comerciales
        </button>
      </ng-container>
    </app-dialog>
  `,
})
export class ProductoFinalDialog {
  private readonly store = inject(StoreService);
  private readonly ui = inject(UiService);
  readonly lote = input.required<Lote>();
  readonly closed = output<void>();
  distribuidor = '';
  precio: number | null = null;
  moneda: 'PEN' | 'USD' = 'PEN';
  fecha = '';
  referencia = '';
  readonly error = signal('');
  readonly distribuidores = computed(() => [...new Set(this.store.misLotes().map((l) => l.comercial?.distribuidor).filter(Boolean))]);
  readonly registro = computed(() => diaLocal(this.lote().fechaRegistro));
  ngOnInit() {
    const c = this.lote().comercial;
    if (!c) return;
    this.distribuidor = c.distribuidor;
    this.precio = c.precioVenta;
    this.moneda = c.moneda;
    this.fecha = c.fechaSalida;
    this.referencia = c.referencia;
  }
  readonly draft = formDraft(() => 'batch/commercial/' + this.lote().id, () => ({ distribuidor: this.distribuidor, precio: this.precio,
    moneda: this.moneda, fecha: this.fecha, referencia: this.referencia }), value => {
    this.distribuidor = value.distribuidor; this.precio = value.precio; this.moneda = value.moneda; this.fecha = value.fecha; this.referencia = value.referencia;
  });
  async guardar() {
    // La salida puede programarse a futuro, pero no puede ser anterior a la existencia del lote.
    if (this.fecha && this.registro() && this.fecha < this.registro())
      return this.error.set('La fecha de salida no puede ser anterior al registro del lote.');
    this.error.set('');
    const hay = this.distribuidor || this.precio !== null || this.fecha || this.referencia;
    const result = await this.store.actualizarDatosComerciales(
      this.lote().id,
      hay
        ? {
            distribuidor: this.distribuidor,
            precioVenta: this.precio === null ? null : Number(this.precio),
            moneda: this.moneda,
            fechaSalida: this.fecha,
            referencia: this.referencia,
          }
        : undefined,
    );
    if (!result.ok) return;
    await this.draft.clear();
    this.ui.toast(`Datos comerciales de ${this.lote().nombre} guardados`);
    this.closed.emit();
  }
}
