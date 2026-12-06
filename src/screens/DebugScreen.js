import { useState, useEffect } from 'react';
import { View, Text, StyleSheet, Alert, ActivityIndicator, Switch } from 'react-native';
import Button from '../components/Button';
import { clearMapCache, isLowStorageForced, setForceLowStorage } from '../services/offlineMapService';

const GREEN = '#2F5D46';

export default function DebugScreen() {
  const [clearing, setClearing] = useState(false);
  const [forceLowStorage, setForceLowStorageState] = useState(false);

  useEffect(() => {
    isLowStorageForced().then(setForceLowStorageState);
  }, []);

  const handleToggleLowStorage = async (val) => {
    setForceLowStorageState(val);
    await setForceLowStorage(val);
  };

  const handleClearMapCache = () => {
    Alert.alert(
      'Clear Map Cache',
      'Select how you want to clear MapLibre cache to test offline maps:',
      [
        {
          text: 'Clear Browsing Cache',
          onPress: async () => {
            setClearing(true);
            try {
              await clearMapCache({ resetAll: false });
              Alert.alert(
                'Browsing Cache Cleared',
                'Temporary tiles cached while browsing online have been deleted. Explicitly downloaded offline trail packs are kept intact so you can test offline rendering.'
              );
            } catch (err) {
              Alert.alert('Error', 'Could not clear map cache: ' + err.message);
            } finally {
              setClearing(false);
            }
          },
        },
        {
          text: 'Reset All (Wipe Everything)',
          style: 'destructive',
          onPress: async () => {
            setClearing(true);
            try {
              await clearMapCache({ resetAll: true });
              Alert.alert(
                'All Map Cache Reset',
                'All MapLibre ambient cache and downloaded offline packs have been completely erased.'
              );
            } catch (err) {
              Alert.alert('Error', 'Could not reset map cache: ' + err.message);
            } finally {
              setClearing(false);
            }
          },
        },
        { text: 'Cancel', style: 'cancel' },
      ]
    );
  };

  return (
    <View style={styles.screen}>
      <View style={styles.debugCard}>
        <View style={styles.debugToggleRow}>
          <View style={{ flex: 1, paddingRight: 12 }}>
            <Text style={styles.debugToggleTitle}>Force Low Storage Space</Text>
            <Text style={styles.debugSubtitle}>
              Simulate insufficient device storage to test download failures.
            </Text>
          </View>
          <Switch
            value={forceLowStorage}
            onValueChange={handleToggleLowStorage}
            trackColor={{ false: '#D1D5DB', true: GREEN }}
            thumbColor="#FFFFFF"
          />
        </View>

        <View style={styles.debugDivider} />

        <Text style={styles.debugSubtitle}>
          Clear MapLibre tile cache to test if downloaded offline maps render when offline.
        </Text>
        {clearing ? (
          <ActivityIndicator size="small" color={GREEN} style={{ marginVertical: 12 }} />
        ) : (
          <Button
            title="Clear Map Cache"
            variant="outline"
            onPress={handleClearMapCache}
            style={styles.debugButton}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#F4F6F5',
    padding: 20,
  },
  debugCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#E5E7EB',
  },
  debugToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 2,
  },
  debugToggleTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: '#1A1A1A',
    marginBottom: 2,
  },
  debugDivider: {
    height: 1,
    backgroundColor: '#E5E7EB',
    marginVertical: 12,
  },
  debugSubtitle: {
    fontSize: 13,
    color: '#6B7280',
    marginBottom: 8,
    lineHeight: 18,
  },
  debugButton: {
    marginVertical: 4,
  },
});
