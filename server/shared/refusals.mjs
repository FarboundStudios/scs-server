// Shared English connection and moderation messages for the launcher and client.
/** Refus qui arrêtent les tentatives automatiques (une action du joueur ou de l'équipe est nécessaire). */
export const FATAL_REFUSALS = new Set(['banned', 'kicked', 'update_required','staff_only','staff_vehicle_required','vehicle_not_allowed','map_module_mismatch','optional_mods_disabled','optional_order_changed','wrong_game','steam_required','steam_refused','steam_unavailable','identity_invalid','password_required','password_wrong','not_listed']);

const utc = value => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
};

/**
 * @param {{ code: string, scope?: string, until?: string|null, reason?: string|null }} refusal
 * @returns {string}
 */
/** Short text for the in-game HUD (at most about 200 characters). */
export function refusalNotice(refusal = {}) {
  const file = typeof refusal.reason === 'string' ? refusal.reason.split('/').slice(-2).join('/').slice(-60) : '';
  const text = refusal.code === 'vehicle_not_allowed'
    ? `HeavyMP: you were removed from the server. Your truck or trailer uses a mod this server does not provide${file ? ` (${file})` : ''}. Use a profile without modded vehicles.`
    : `HeavyMP: ${describeRefusal(refusal)}`;
  return text.replace(/\s+/g, ' ').trim().slice(0, 200);
}
export function describeRefusal({ code, until, reason } = {}) {
  const why = typeof reason === 'string' && reason.trim() ? ` Reason: ${reason.trim().slice(0, 200)}.` : '';
  const end = until && utc(until);
  switch (code) {
    case 'banned':
      return 'You are banned from this server'+(end?' until '+end:'')+'.'+why;
    case 'kicked': return `You were kicked from the server.${why}`;
    case 'update_required': return 'This server requires a compatible launcher version.';
    case 'wrong_game': return 'This server runs a different game than the one you started.';
    case 'steam_required': return 'This server needs a Steam sign-in. Connect again and sign in when your browser opens.';
    case 'steam_refused': return 'Steam did not confirm your sign-in for this server. Connect again and sign in once more.';
    case 'steam_unavailable': return 'This server could not reach Steam to confirm your sign-in. Try again in a few minutes.';
    case 'staff_only': return 'This server is restricted to this server’s staff.';
    case 'password_required': return 'This server needs a password. Ask its owner for it, enter it, then connect again.';
    case 'password_wrong': return 'Wrong server password. Check it, then connect again.';
    case 'password_attempts': return 'Too many wrong passwords were sent to this server. Retrying automatically…';
    case 'not_listed': return 'Only players added by this server’s owner can join.'+(/^[a-f0-9]{64}$/.test(reason??'')?' To be added, send them your fingerprint: '+reason:'');
    case 'staff_vehicle_required': return 'This vehicle is restricted to this server’s staff. Select a truck or a standard escort vehicle before reconnecting.';
    case 'vehicle_not_allowed': return `Your truck or trailer uses a mod this server does not provide.${why} Select a profile without modded vehicles, or ask the server owner to add the mod, then reconnect.`;
    case 'server_busy': return 'Server busy. Retrying automatically…';
    case 'identity_in_use': return 'This profile is already connected. Close the other launcher.';
    case 'identity_invalid': return 'The server could not confirm your player identity. Update the launcher and try again.';
    case 'access_denied': return 'Access denied by the server.';
    case 'map_module_mismatch': return 'This server requires a different ETS2 map module. Start HeavyMP with the correct career and an up-to-date launcher.';
    case 'optional_mods_disabled': return 'This server has disabled optional mods. Close ETS2 and play again without them.';
    case 'optional_order_changed': return 'The server optional load order changed. Close ETS2 and launch again using the latest launcher.';
    case 'map_mismatch': return 'Map mismatch. Update HeavyMP and restart ETS2 from the launcher.';
    case 'game_version': return 'Game version not compatible with the server.';
    case 'name': return 'Name rejected by the server.';
    case 'name_taken': return 'This name is already in use on the server.';
    case 'protocol': return 'Launcher version not compatible with the server.';
    case 'room_full': return 'The server is full.';
    default: return `Server: ${code}`;
  }
}
