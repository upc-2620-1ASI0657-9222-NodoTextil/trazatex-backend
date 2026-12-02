import { describe, expect, it } from 'vitest';
import { Route } from '@angular/router';
import { routes } from './app.routes';
import { NAV } from './layout/shell.component';

describe('rutas', () => {
  const find = (list: Route[]): Route | undefined => {
    for (const r of list) {
      if (r.path === 'fallas') return r;
      const c = r.children && find(r.children);
      if (c) return c;
    }
    return undefined;
  };

  it('/fallas es una página propia, solo para el Administrador, en lugar de redirigir a Analítica', async () => {
    const ruta = find(routes)!;
    expect(ruta.redirectTo).toBeUndefined();
    expect(ruta.canActivate).toHaveLength(1);
    const pagina = await (ruta.loadComponent!() as Promise<{ name: string }>);
    expect(pagina.name).toContain('FallasPage');
  });

  it('el menú lateral tiene la entrada «Fallas» para el Administrador', () => {
    expect(NAV.find((n) => n.path === '/fallas')).toMatchObject({ label: 'Fallas', roles: ['Administrador de Empresa'] });
  });
});
