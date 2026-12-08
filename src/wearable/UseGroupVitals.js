import { useEffect, useState } from 'react';
import GroupHealthController from './GroupHealth';

export function useGroupVitals(groupId, everyMs = 5000) {
  const [members, setMembers] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!groupId) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const m = await GroupHealthController.loadGroup(groupId);
        if (!cancelled) { setMembers(m); setError(''); }
      } catch (e) {
        if (!cancelled) setError('Could not load group vitals.');
      }
    };
    tick();
    const id = setInterval(tick, everyMs);
    return () => { cancelled = true; clearInterval(id); };
  }, [groupId, everyMs]);

  return { members, error };
}
