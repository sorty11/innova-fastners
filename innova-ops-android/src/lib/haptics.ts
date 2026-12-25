import { Capacitor } from "@capacitor/core";
import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";

const canHaptic = () => Capacitor.isNativePlatform();

export function hapticLight(): void {
  if (!canHaptic()) return;
  void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
}

export function hapticMedium(): void {
  if (!canHaptic()) return;
  void Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {});
}

export function hapticSelection(): void {
  if (!canHaptic()) return;
  void Haptics.selectionChanged().catch(() => {});
}

export function hapticSuccess(): void {
  if (!canHaptic()) return;
  void Haptics.notification({ type: NotificationType.Success }).catch(() => {});
}

export function hapticWarning(): void {
  if (!canHaptic()) return;
  void Haptics.notification({ type: NotificationType.Warning }).catch(() => {});
}

export function hapticError(): void {
  if (!canHaptic()) return;
  void Haptics.notification({ type: NotificationType.Error }).catch(() => {});
}
