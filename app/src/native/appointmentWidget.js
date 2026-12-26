import { benefitBindingFromStatus } from "./benefitNativeClient.js";
import { pairedHubClient } from "./pairedHubClient.js";
import { addDays, calendarDays } from "../domain/localAppointments.js";
import { shopDateKey } from "../shopDate.js";
import { projectBusyTimes } from '../shopPrivacy.js';

export async function publishAppointmentWidget(status, records, exchange = {}) {
  if (!status.nativeAvailable || status.platform !== "android") return { available: false };
  const today = shopDateKey();
  const dates = [...new Set([...calendarDays(today, "month"), ...Array.from({ length: 14 }, (_, offset) => addDays(today, offset))])].sort();
  const days = dates.map(date => { return { date,
    count: records.filter(r => r.storeId === status.storeId && r.date === date && r.status !== "cancelled").length }; });
  const [widget] = await Promise.all([
    pairedHubClient.appointmentWidget({ action: "publish", expected: benefitBindingFromStatus(status), days,
      pending: exchange.pending ?? 0, review: exchange.review ?? 0 }),
    pairedHubClient.privacy({ action: 'publish', storeId: status.storeId, blocks: projectBusyTimes(records, status.storeId, dates) }),
  ]);
  return widget;
}
export async function consumeAppointmentWidgetNavigation(status) {
  if (!status.nativeAvailable || status.platform !== "android") return { open: false };
  return pairedHubClient.appointmentWidget({ action: "consumeNavigation", expected: benefitBindingFromStatus(status) });
}
