import { useCallback, useMemo, useState } from 'react';
import { Link } from 'expo-router';
import { ActivityIndicator, Pressable, RefreshControl, StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { DraggableTodoList } from '@/components/draggable-todo-list';
import { SymbolIcon } from '@/components/symbol-icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { TodoFilterBar } from '@/components/todo-filter-bar';
import { TodoInput } from '@/components/todo-input';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useTodos } from '@/hooks/use-todos';
import { filterTodos, type TodoFilter } from '@/lib/todo-types';

const today = new Date().toLocaleDateString('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
});

const EMPTY_FILTER_MESSAGES: Record<TodoFilter, { title: string; text: string }> = {
  all: { title: 'All clear', text: 'Nothing to do. Add a task above to get started.' },
  active: { title: 'No active tasks', text: 'Everything is done. Add a task above to get started.' },
  completed: { title: 'Nothing completed yet', text: 'Finished tasks will show up here.' },
};

export default function TasksScreen() {
  const theme = useTheme();
  const {
    todos,
    activeCount,
    completedCount,
    isReady,
    google,
    syncStatus,
    addTodo,
    toggleTodo,
    updateTodo,
    deleteTodo,
    clearCompleted,
    reorderTodos,
    syncGoogle,
    reloadTodos,
  } = useTodos();
  const [filter, setFilter] = useState<TodoFilter>('all');
  const insets = useSafeAreaInsets();
  const [refreshing, setRefreshing] = useState(false);

  const filteredTodos = useMemo(() => filterTodos(todos, filter), [todos, filter]);
  const emptyMessage = EMPTY_FILTER_MESSAGES[filter];

  // Scroll state for drag auto-scroll (see DraggableTodoList): the list
  // is an Animated.ScrollView so the dragged row's worklets can read the
  // scroll offset and scroll it with Reanimated's scrollTo(). All four
  // values are stable, so passing them as props keeps the draggable
  // rows' memo() intact.
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const scrollY = useSharedValue(0);
  const viewportHeight = useSharedValue(0);
  const contentHeight = useSharedValue(0);
  const scrollHandler = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.value = event.contentOffset.y;
    },
  });

  // Reordering a filtered list only reorders the visible tasks: hidden
  // tasks keep their slots in the full list, so switching back to All
  // does not scramble the order.
  const handleReorder = useCallback(
    (orderedIds: string[]) => {
      if (filter === 'all') {
        return reorderTodos(orderedIds);
      }

      const visibleIds = new Set(orderedIds);
      let nextVisible = 0;
      const merged = todos.map((todo) => (visibleIds.has(todo.id) ? orderedIds[nextVisible++] : todo.id));
      return reorderTodos(merged);
    },
    [filter, todos, reorderTodos],
  );

  // Pull-to-refresh (and the error banner's retry) re-fetch from the source
  // of truth: Google Tasks when connected, local storage otherwise.
  const refresh = useCallback(async () => {
    if (google) {
      await syncGoogle();
    } else {
      await reloadTodos();
    }
  }, [google, reloadTodos, syncGoogle]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  }, [refresh]);

  const showSyncing = isReady && syncStatus.kind === 'syncing';
  const showSyncError = isReady && syncStatus.kind === 'error';

  return (
    <>
        <ThemedView style={styles.screen}>
          <Animated.ScrollView
            ref={scrollRef}
            style={styles.screen}
            keyboardShouldPersistTaps="handled"
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                tintColor={theme.textSecondary}
                colors={[theme.textSecondary]}
              />
            }
            scrollEventThrottle={16}
            onScroll={scrollHandler}
            onLayout={(event) => {
              viewportHeight.value = event.nativeEvent.layout.height;
            }}
            onContentSizeChange={(_width, height) => {
              contentHeight.value = height;
            }}
            contentContainerStyle={[
              styles.listContent,
              {
                paddingTop: insets.top + Spacing.four,
                paddingBottom: insets.bottom + Spacing.five,
                paddingLeft: insets.left + Spacing.four,
                paddingRight: insets.right + Spacing.four,
              },
            ]}>
            <View style={styles.header}>
              <View style={styles.titleRow}>
                <View>
                  <ThemedText type="small" themeColor="textSecondary" style={styles.date}>
                    {today}
                  </ThemedText>
                  <ThemedText type="title" style={styles.title}>
                    Tasks
                  </ThemedText>
                  {todos.length > 0 && (
                    <ThemedText type="small" themeColor="textSecondary" style={styles.counts}>
                      {activeCount} active · {completedCount} completed
                    </ThemedText>
                  )}
                </View>
                <Link href="/settings" asChild>
                  <Pressable
                    accessibilityLabel="Settings"
                    hitSlop={12}
                    style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}>
                    <SymbolIcon
                      name={{ ios: 'gearshape', android: 'settings', web: 'settings' }}
                      size={20}
                    />
                  </Pressable>
                </Link>
              </View>

              <TodoInput onAdd={addTodo} disabled={!isReady} />

              {todos.length > 0 && (
                <TodoFilterBar
                  filter={filter}
                  totalCount={todos.length}
                  activeCount={activeCount}
                  completedCount={completedCount}
                  onFilterChange={setFilter}
                  onClearCompleted={clearCompleted}
                />
              )}
            </View>

            {showSyncing && (
              <View style={styles.syncRow}>
                <ActivityIndicator size="small" color={theme.textSecondary} />
                <ThemedText type="small" themeColor="textSecondary">
                  {syncStatus.message ?? 'Syncing…'}
                </ThemedText>
              </View>
            )}

            {showSyncError && (
              <View style={[styles.errorBanner, { backgroundColor: theme.dangerSoft }]}>
                <ThemedText type="small" style={[styles.errorText, { color: theme.danger }]}>
                  {syncStatus.message ?? 'Sync failed.'}
                </ThemedText>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Retry sync"
                  hitSlop={12}
                  onPress={onRefresh}
                  style={({ pressed }) => [styles.retryButton, pressed && styles.pressed]}>
                  <ThemedText type="smallBold" style={{ color: theme.danger }}>
                    Retry
                  </ThemedText>
                </Pressable>
              </View>
            )}

            {!isReady ? (
              <View style={styles.loadingState}>
                <ActivityIndicator size="large" color={theme.textSecondary} />
                <ThemedText type="small" themeColor="textSecondary">
                  Loading tasks…
                </ThemedText>
              </View>
            ) : filteredTodos.length === 0 ? (
              <View style={styles.emptyState}>
                <View style={styles.emptyIcon}>
                  <SymbolIcon
                    name={{ ios: 'checkmark.circle', android: 'check_circle', web: 'check_circle' }}
                    size={32}
                  />
                </View>
                <ThemedText type="smallBold">{emptyMessage.title}</ThemedText>
                <ThemedText type="small" themeColor="textSecondary" style={styles.emptyText}>
                  {emptyMessage.text}
                </ThemedText>
              </View>
            ) : (
              <DraggableTodoList
                todos={filteredTodos}
                onToggle={toggleTodo}
                onDelete={deleteTodo}
                onUpdate={updateTodo}
                onReorder={handleReorder}
                scrollRef={scrollRef}
                scrollY={scrollY}
                viewportHeight={viewportHeight}
                contentHeight={contentHeight}
              />
            )}
          </Animated.ScrollView>
        </ThemedView>
    </>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  listContent: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    // Lets the content fill the screen so pull-to-refresh works even with
    // few or no tasks (otherwise there is nothing to pull against).
    flexGrow: 1,
  },
  header: {
    gap: Spacing.three,
    paddingBottom: Spacing.four,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.three,
    marginBottom: Spacing.one,
  },
  date: {
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 2,
  },
  title: {
    fontSize: 40,
    lineHeight: 44,
    fontFamily: 'Ubuntu-Bold',
  },
  counts: {
    marginTop: Spacing.one,
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(128,128,128,0.12)',
  },
  pressed: {
    opacity: 0.6,
  },
  syncRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingBottom: Spacing.three,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderRadius: 12,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    marginBottom: Spacing.three,
  },
  errorText: {
    flex: 1,
  },
  retryButton: {
    paddingVertical: Spacing.one,
    paddingHorizontal: Spacing.one,
  },
  loadingState: {
    paddingVertical: Spacing.seven,
    alignItems: 'center',
    gap: Spacing.two,
  },
  emptyState: {
    paddingVertical: Spacing.six,
    alignItems: 'center',
    gap: Spacing.one,
  },
  emptyIcon: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(128,128,128,0.12)',
    marginBottom: Spacing.two,
  },
  emptyText: {
    textAlign: 'center',
  },
});
