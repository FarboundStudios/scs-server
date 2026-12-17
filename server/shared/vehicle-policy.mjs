// Vehicle definitions a server accepts from players (MOD_VEHICLE_POLICY).
// A truck or trailer that uses a definition the game, the server add-ons or HeavyMP do not provide cannot be
// built by the other players' game. kick: the player is removed. replace: the player stays, the vehicle is not
// sent to the others (they see the stock fallback). off: no check.
export const VEHICLE_POLICIES = ['kick', 'replace', 'off'];
export function vehiclePolicySetting(value = 'kick') {
  const policy = String(value ?? 'kick').trim().toLowerCase() || 'kick';
  if (!VEHICLE_POLICIES.includes(policy)) throw new Error('MOD_VEHICLE_POLICY must be kick, replace or off.');
  return policy;
}
// Content shipped by HeavyMP itself (staff and escort vehicles): not part of the game archives.
const HEAVYMP_OWN = /^\/def\/vehicle\/(?:truck\/heavymp\.(?:megane|escort|ambulance|sedan)\/|[fr]_(?:wheel|tire|disc|hub|nuts|cover)\/heavymp_(?:megane|escort|ambulance|sedan)\.sii$)/;
export const isHeavyMpVehicle = path => HEAVYMP_OWN.test(path);
/** Every segment of a vehicle appearance: the vehicle itself, or a trailer followed by its chained trailers. */
export const appearanceParts = appearance => appearance ? [appearance, ...(Array.isArray(appearance.children) ? appearance.children : [])] : [];
/** First definition path that `allowed` refuses, or null when the whole appearance is accepted. */
export function unknownVehiclePath(appearance, allowed) {
  for (const part of appearanceParts(appearance))
    for (const item of part.accessories ?? [])
      if (typeof item?.path === 'string' && !allowed(item.path.toLowerCase())) return item.path;
  return null;
}
export const vehicleAllowed = (stock, addons) => path => stock.has(path) || addons.has(path) || isHeavyMpVehicle(path);
