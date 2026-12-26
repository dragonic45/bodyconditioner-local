export const DEFAULT_CENTRAL_SESSION_HOURS = 8;
export const MAX_CENTRAL_SESSION_HOURS = 24;
export const centralSessionHoursValid = value => Number.isInteger(value) && value >= 1 && value <= MAX_CENTRAL_SESSION_HOURS;
export const normalizeCentralSessionHours = value => centralSessionHoursValid(value) ? value : DEFAULT_CENTRAL_SESSION_HOURS;
export const MIN_PC_SESSION_HOURS = 8;
export const pcSessionHoursValid = value => Number.isInteger(value) && value >= MIN_PC_SESSION_HOURS && value <= MAX_CENTRAL_SESSION_HOURS;
export const normalizePcSessionHours = value => pcSessionHoursValid(value) ? value : DEFAULT_CENTRAL_SESSION_HOURS;
