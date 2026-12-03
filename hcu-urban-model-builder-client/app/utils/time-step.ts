import type IntlService from 'ember-intl/services/intl';

/** The model version's time units in the current language ("Stunden"). */
export function timeUnitsLabel(intl: IntlService, timeUnits?: string | null) {
  const key = `time_units.${timeUnits}`;
  return intl.exists(key) ? intl.t(key) : (timeUnits ?? '');
}

/** "t = 6,25 Stunden · Schritt 26 von 97" for step `index` of `times`. */
export function formatTimeStep(
  intl: IntlService,
  times: number[],
  index: number,
  timeUnits?: string | null,
) {
  const time = times[index];
  return intl.t('components.simulate_modal.time_step_value', {
    time:
      time === undefined
        ? '–'
        : intl.formatNumber(time, { maximumFractionDigits: 4 }),
    units: timeUnitsLabel(intl, timeUnits),
    step: index + 1,
    total: times.length,
  });
}
