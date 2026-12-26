import { describe, expect, it } from 'vitest';
import { resolveMaterialVisual, STOREFRONT_MATERIALS } from './materials';

describe('resolveMaterialVisual', () => {
  it('maps the four canonical workshop materials to their shared Lucide symbols and tokens', () => {
    expect(resolveMaterialVisual('PLA')).toMatchObject({
      key: 'pla',
      symbolId: '#i-mat-pla',
      colorVar: 'var(--mat-pla)',
    });
    expect(resolveMaterialVisual('Resina')).toMatchObject({
      key: 'resina',
      symbolId: '#i-mat-resina',
      colorVar: 'var(--mat-resina)',
    });
    expect(resolveMaterialVisual('PETG')).toMatchObject({
      key: 'petg',
      symbolId: '#i-mat-petg',
      colorVar: 'var(--mat-petg)',
    });
    expect(resolveMaterialVisual('Flex')).toMatchObject({
      key: 'flex',
      symbolId: '#i-mat-flex',
      colorVar: 'var(--mat-flex)',
    });
  });

  it('normalizes case, whitespace, and TPU/SLA variants', () => {
    expect(resolveMaterialVisual('  tpu flexible ')).toMatchObject({ key: 'flex' });
    expect(resolveMaterialVisual('sla')).toMatchObject({ key: 'resina' });
    expect(resolveMaterialVisual('PLA seda')).toMatchObject({ key: 'pla' });
  });

  it('returns a safe fallback for custom or empty materials', () => {
    expect(resolveMaterialVisual('Otros: ABS')).toEqual({
      key: 'other',
      label: 'Otros: ABS',
      symbolId: '#i-layers',
      colorVar: 'var(--sys-text-muted)',
      processLabel: 'Impresión 3D',
      summary: 'Consultá disponibilidad y terminación.',
    });
    expect(resolveMaterialVisual('')).toMatchObject({ key: 'other', label: 'A consultar' });
    expect(STOREFRONT_MATERIALS).toHaveLength(4);
  });
});
