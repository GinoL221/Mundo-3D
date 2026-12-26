export type MaterialKey = 'pla' | 'resina' | 'petg' | 'flex' | 'other';

export interface MaterialVisualMeta {
  key: MaterialKey;
  label: string;
  symbolId: string;
  colorVar: string;
  processLabel: string;
  summary: string;
}

export const STOREFRONT_MATERIALS: readonly MaterialVisualMeta[] = [
  {
    key: 'pla',
    label: 'PLA',
    symbolId: '#i-mat-pla',
    colorVar: 'var(--mat-pla)',
    processLabel: 'Filamento FDM',
    summary: 'Rígido y versátil. Ideal para figuras, cosplay y decoración de interior.',
  },
  {
    key: 'resina',
    label: 'Resina',
    symbolId: '#i-mat-resina',
    colorVar: 'var(--mat-resina)',
    processLabel: 'Fotopolímero SLA',
    summary: 'Detalle fino y superficie lisa para bustos y miniaturas.',
  },
  {
    key: 'petg',
    label: 'PETG',
    symbolId: '#i-mat-petg',
    colorVar: 'var(--mat-petg)',
    processLabel: 'Filamento FDM',
    summary: 'Más resistente a la humedad y al uso diario.',
  },
  {
    key: 'flex',
    label: 'Flex',
    symbolId: '#i-mat-flex',
    colorVar: 'var(--mat-flex)',
    processLabel: 'Filamento TPU',
    summary: 'Se dobla y vuelve sin quebrarse. Ideal para piezas articuladas.',
  },
];

const FALLBACK_META: MaterialVisualMeta = {
  key: 'other',
  label: 'Material',
  symbolId: '#i-layers',
  colorVar: 'var(--sys-text-muted)',
  processLabel: 'Impresión 3D',
  summary: 'Consultá disponibilidad y terminación.',
};

export function resolveMaterialVisual(material: string | null | undefined): MaterialVisualMeta {
  const raw = (material ?? '').trim();
  const normalized = raw.toLowerCase();

  if (normalized === 'pla' || normalized.startsWith('pla ')) {
    return STOREFRONT_MATERIALS[0];
  }
  if (normalized.includes('resina') || normalized === 'sla') {
    return STOREFRONT_MATERIALS[1];
  }
  if (normalized.includes('petg')) {
    return STOREFRONT_MATERIALS[2];
  }
  if (normalized.includes('flex') || normalized.includes('tpu')) {
    return STOREFRONT_MATERIALS[3];
  }

  return {
    ...FALLBACK_META,
    label: raw || 'A consultar',
  };
}
