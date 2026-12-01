import { Droplet, Mountain, Search, Snowflake, Thermometer, Trash2, TriangleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { BUILT_IN_TEMPLATES } from '../../data/templates';
import { TEMP_COLORS, hazmatColor } from '../../domain/colors';
import { isBulk } from '../../domain/geometry';
import { materialColor } from '../../domain/materials';
import { formatDims, formatMaterialVolume, formatWeight } from '../../domain/units';
import type { ItemTemplate } from '../../domain/types';
import { useI18n } from '../../i18n';
import { materialName, tempLabel, templateGroupLabel } from '../../i18n/domain';
import { useUnitSystem } from '../../state/hooks';
import { useStore } from '../../state/store';
import { IconButton } from '../common/Button';
import { Chip } from '../common/Chip';
import { TextInput } from '../common/fields';

/** User library first, then the built-in templates. */
export function useAllTemplates(): ItemTemplate[] {
  const library = useStore((s) => s.library);
  return useMemo(() => [...library, ...BUILT_IN_TEMPLATES], [library]);
}

/** Display group of a template: saved by the user, liquids, dry bulk, or general freight. */
export function templateGroup(t: ItemTemplate): 'Saved' | 'Liquids' | 'Dry bulk' | 'General freight' {
  if (!t.builtIn) return 'Saved';
  if (!t.spec.material) return 'General freight';
  return t.spec.material.state === 'solid' ? 'Dry bulk' : 'Liquids';
}

export const TEMPLATE_GROUPS = ['Saved', 'General freight', 'Liquids', 'Dry bulk'] as const;

const matches = (tpl: ItemTemplate, q: string, locale: 'en' | 'zh') =>
  [
    tpl.spec.name,
    tpl.spec.sku,
    tpl.spec.category,
    tpl.spec.origin,
    tpl.spec.hazmat?.unNumber ?? '',
    tpl.contents ?? '',
    tpl.spec.material?.name ?? '',
    tpl.spec.material ? materialName(tpl.spec.material.materialId, tpl.spec.material.name, locale) : '',
  ].some((s) => s.toLowerCase().includes(q));

/** Searchable list of built-in and saved templates, grouped (saved, general freight, liquids, dry bulk). */
export function TemplatePicker({ onPick, className = '' }: { onPick: (template: ItemTemplate) => void; className?: string }) {
  const { t, locale } = useI18n();
  const sys = useUnitSystem();
  const removeTemplate = useStore((s) => s.removeTemplate);
  const all = useAllTemplates();
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const list = q ? all.filter((tpl) => matches(tpl, q, locale)) : all;

  return (
    <div className={`flex flex-col gap-2 ${className}`}>
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
        <TextInput className="pl-8" placeholder={t('tpl.searchPlaceholder', { n: all.length })} value={query} onChange={(e) => setQuery(e.target.value)} aria-label={t('tpl.searchAria')} autoFocus />
      </div>
      <div className="max-h-72 overflow-y-auto rounded-lg border border-line" role="listbox" aria-label={t('tpl.searchAria')}>
        {list.length === 0 && <p className="px-3 py-6 text-center text-xs text-muted">{t('tpl.noMatch', { query })}</p>}
        {TEMPLATE_GROUPS.map((group) => {
          const items = list.filter((tpl) => templateGroup(tpl) === group);
          if (!items.length) return null;
          const groupLabel = templateGroupLabel(group, locale);
          return (
            <div key={group} role="group" aria-label={groupLabel}>
              <div className="sticky top-0 z-10 border-b border-line bg-canvas px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted">{groupLabel}</div>
              <ul>
                {items.map((tpl) => (
                  <li key={tpl.id} className="group flex items-center border-b border-line last:border-b-0 hover:bg-canvas">
                    <button type="button" role="option" aria-selected={false} onClick={() => onPick(tpl)} className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left focus-visible:bg-accent-soft focus-visible:outline-none">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-ink">{tpl.spec.name}</span>
                        <span className="block truncate text-xs text-muted">
                          {[tpl.spec.category, tpl.contents].filter(Boolean).join(' · ')}
                          {tpl.spec.category || tpl.contents ? ' · ' : ''}
                          <span className="font-mono num">
                            {isBulk(tpl.spec) ? t(tpl.spec.material?.state === 'solid' ? 'tpl.dumpLoad' : 'tpl.tankerFill') : formatDims(tpl.spec.dims, sys)} · {formatWeight(tpl.spec.weightKg, sys)}
                          </span>
                        </span>
                      </span>
                      {tpl.spec.material && (
                        <Chip className="shrink-0" title={materialName(tpl.spec.material.materialId, tpl.spec.material.name, locale)}>
                          {tpl.spec.material.state === 'solid' ? (
                            <Mountain className="h-3 w-3" style={{ color: materialColor(tpl.spec.material.materialId, 'solid') }} />
                          ) : (
                            <Droplet className="h-3 w-3" style={{ color: materialColor(tpl.spec.material.materialId) }} />
                          )}
                          {formatMaterialVolume(tpl.spec.material.volumeL, tpl.spec.material.state, sys)}
                        </Chip>
                      )}
                      {tpl.spec.temp !== 'ambient' && (
                        <Chip className="shrink-0" title={tempLabel(tpl.spec.temp, locale)}>
                          {tpl.spec.temp === 'frozen' ? <Snowflake className="h-3 w-3" style={{ color: TEMP_COLORS.frozen }} /> : <Thermometer className="h-3 w-3" style={{ color: TEMP_COLORS.chilled }} />}
                          {tempLabel(tpl.spec.temp, locale)}
                        </Chip>
                      )}
                      {tpl.spec.hazmat && (
                        <Chip className="shrink-0" title={t('scene.legendClass', { cls: tpl.spec.hazmat.hazClass })}>
                          <TriangleAlert className="h-3 w-3" style={{ color: hazmatColor(tpl.spec.hazmat.hazClass) }} />
                          {tpl.spec.hazmat.unNumber}
                        </Chip>
                      )}
                    </button>
                    {!tpl.builtIn && (
                      <IconButton label={t('tpl.deleteAria', { name: tpl.spec.name })} size="sm" className="mr-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => removeTemplate(tpl.id)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </IconButton>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}
