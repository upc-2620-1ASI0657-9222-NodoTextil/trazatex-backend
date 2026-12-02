import { ChangeDetectionStrategy, Component, ElementRef, computed, forwardRef, input, signal, viewChild } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';

const normalizar = (v: string) => v.normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('es');

/** Primer valor ya usado que continúa lo escrito (sin distinguir mayúsculas ni tildes). Sin texto no se sugiere nada. */
export function sugerencia(texto: string, opciones: readonly (string | undefined | null)[]): string {
  const buscado = normalizar(texto);
  if (!buscado.trim()) return '';
  return opciones.find((o): o is string => !!o && o.length > texto.length && normalizar(o).startsWith(buscado)) ?? '';
}

/**
 * Campo de texto libre con autocompletado tenue: la continuación se pinta detrás del texto y
 * solo se acepta con Tab. Nunca cambia el valor por sí solo.
 */
@Component({
  selector: 'app-sugerido',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => SugeridoComponent), multi: true }],
  template: `
    <input
      #campo
      class="input"
      type="text"
      autocomplete="off"
      aria-autocomplete="inline"
      [value]="valor()"
      [disabled]="inhabilitado()"
      [attr.name]="nombre()"
      [attr.placeholder]="placeholder()"
      [attr.maxlength]="maxlength()"
      [attr.aria-label]="etiqueta()"
      [attr.aria-description]="visible() ? 'Sugerencia: ' + visible() + '. Pulsa Tab para aceptarla.' : null"
      (input)="escribir($any($event.target).value)"
      (focus)="enfocado.set(true)"
      (blur)="salir()"
      (keydown.tab)="aceptar($any($event))"
    />
    @if (visible()) {
      <span class="fantasma" aria-hidden="true">
        <span class="escrito" [attr.data-texto]="valor()"></span><span class="resto" [attr.data-texto]="visible().slice(valor().length)"></span>
        <kbd data-texto="Tab"></kbd>
      </span>
    }
  `,
  styles: `
    :host { display: block; position: relative; min-width: 0; }
    .input { width: 100%; }
    .fantasma { position: absolute; inset: 0; display: flex; align-items: center; padding: 0 0.7rem; overflow: hidden; white-space: pre; pointer-events: none; font-weight: 400; }
    .fantasma span::before, .fantasma kbd::before { content: attr(data-texto); }
    .escrito { visibility: hidden; }
    .resto { color: var(--muted); opacity: 0.75; }
    kbd { margin-left: auto; padding: 0 0.3rem; font: 600 0.65rem var(--f-body); color: var(--muted); border: 1px solid var(--hair-2); }
  `,
})
export class SugeridoComponent implements ControlValueAccessor {
  readonly opciones = input<readonly (string | undefined | null)[]>([]);
  readonly placeholder = input<string | null>(null);
  readonly etiqueta = input<string | null>(null);
  readonly maxlength = input<number | null>(null);
  readonly nombre = input<string | null>(null);
  private readonly campo = viewChild.required<ElementRef<HTMLInputElement>>('campo');

  readonly valor = signal('');
  readonly enfocado = signal(false);
  readonly inhabilitado = signal(false);
  readonly visible = computed(() => (this.enfocado() && !this.inhabilitado() ? sugerencia(this.valor(), this.opciones()) : ''));

  private cambio: (v: string) => void = () => undefined;
  private tocado: () => void = () => undefined;

  writeValue(v: string | null) { this.valor.set(v ?? ''); }
  registerOnChange(fn: (v: string) => void) { this.cambio = fn; }
  registerOnTouched(fn: () => void) { this.tocado = fn; }
  setDisabledState(disabled: boolean) { this.inhabilitado.set(disabled); }

  escribir(v: string) {
    this.valor.set(v);
    this.cambio(v);
  }
  salir() {
    this.enfocado.set(false);
    this.tocado();
  }
  aceptar(event: KeyboardEvent) {
    const propuesta = this.visible();
    const input = this.campo().nativeElement;
    // Con Mayús+Tab, o con el cursor a mitad del texto, Tab conserva su comportamiento normal.
    if (!propuesta || event.shiftKey || (input.selectionStart ?? input.value.length) < input.value.length) return;
    event.preventDefault();
    input.value = propuesta;
    this.escribir(propuesta);
  }
}
