import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, common } from '../styles/theme';
import { useCurrentUser } from '../auth/useCurrentUser';
import { useGroupVitals } from '../wearable/UseGroupVitals';

const STATUS = {
  normal: { label: 'Normal', color: colors.primary },
  elevated: { label: 'Elevated', color: '#C0392B' },
  stale: { label: 'No recent data', color: colors.stone },
};

export default function GroupVitalsScreen() {
  const me = useCurrentUser();
  const groupId = me.groupId || me.groupIds?.[0] || process.env.EXPO_PUBLIC_DEMO_GROUP_ID || null;
  const { members, error } = useGroupVitals(groupId);

  return (
    <ScrollView style={common.screen} contentContainerStyle={common.content}>
      <Text style={styles.heading}>Group vitals</Text>
      <Text style={styles.small}>Members who are sharing their heart rate. Updates every few seconds.</Text>
      {error ? <Text style={[styles.small, { color: '#C0392B' }]}>{error}</Text> : null}
      {!groupId ? <Text style={styles.small}>No group set for this user.</Text> : null}
      {groupId && !members.length && !error ? (
        <Text style={styles.small}>Nobody is sharing yet. Connect a wearable with sharing on.</Text>
      ) : null}

      {members.map((m) => {
        const s = STATUS[m.status] || STATUS.normal;
        return (
          <View key={m.uid} style={[common.card, styles.row]}>
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{m.name}{m.isMe ? ' (you)' : ''}</Text>
              <Text style={[styles.status, { color: s.color }]}>{s.label} · {m.pctOfMax}% of max</Text>
            </View>
            <Text style={styles.bpm}>{m.status === 'stale' ? '--' : m.bpm}</Text>
            <Text style={styles.unit}>bpm</Text>
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 22, fontWeight: '700', color: colors.ink },
  small: { fontSize: 13, color: colors.stone },
  row: { flexDirection: 'row', alignItems: 'baseline', gap: 6 },
  name: { fontSize: 16, fontWeight: '600', color: colors.ink },
  status: { fontSize: 13, marginTop: 2 },
  bpm: { fontSize: 32, fontWeight: '700', color: colors.ink },
  unit: { fontSize: 14, color: colors.stone },
});