import { Alert, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { TodoFilter } from '@/lib/todo-types';

const FILTERS: { id: TodoFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'completed', label: 'Completed' },
];

type TodoFilterBarProps = {
  filter: TodoFilter;
  totalCount: number;
  activeCount: number;
  completedCount: number;
  onFilterChange(filter: TodoFilter): void;
  onClearCompleted(): Promise<void>;
};

export function TodoFilterBar({
  filter,
  totalCount,
  activeCount,
  completedCount,
  onFilterChange,
  onClearCompleted,
}: TodoFilterBarProps) {
  const theme = useTheme();
  const counts: Record<TodoFilter, number> = { all: totalCount, active: activeCount, completed: completedCount };

  // Clearing completed removes several tasks at once, so it gets the same
  // native confirmation as deleting a single task.
  const confirmClearCompleted = () => {
    Alert.alert(
      `Clear ${completedCount} completed ${completedCount === 1 ? 'task' : 'tasks'}?`,
      'Completed tasks will be deleted.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: () => {
            void onClearCompleted();
          },
        },
      ],
    );
  };

  return (
    <View style={styles.bar}>
      <View
        accessibilityRole="tablist"
        style={[styles.pills, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
        {FILTERS.map(({ id, label }) => {
          const selected = filter === id;
          return (
            <Pressable
              key={id}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              accessibilityLabel={`${label}, ${counts[id]} tasks`}
              hitSlop={4}
              onPress={() => onFilterChange(id)}
              style={[
                styles.pill,
                {
                  backgroundColor: selected ? theme.accent : 'transparent',
                },
              ]}>
              <ThemedText
                type="smallBold"
                style={[styles.pillLabel, { color: selected ? theme.background : theme.textSecondary }]}>
                {label} {counts[id]}
              </ThemedText>
            </Pressable>
          );
        })}
      </View>

      {completedCount > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Clear ${completedCount} completed tasks`}
          hitSlop={12}
          onPress={confirmClearCompleted}
          style={({ pressed }) => [styles.clearButton, pressed && styles.pressed]}>
          <ThemedText type="small" style={{ color: theme.danger }}>
            Clear completed
          </ThemedText>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
  },
  pills: {
    flexDirection: 'row',
    borderWidth: 1,
    borderRadius: 999,
    padding: 3,
    gap: 2,
  },
  pill: {
    borderRadius: 999,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
    minHeight: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillLabel: {
    fontSize: 13,
    lineHeight: 18,
  },
  clearButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: Spacing.one,
  },
  pressed: {
    opacity: 0.6,
  },
});
