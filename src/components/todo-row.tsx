import { memo, useEffect, useState } from 'react';
import {
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
  type LayoutChangeEvent,
  type ViewStyle,
} from 'react-native';
import Animated, {
  FadeIn,
  FadeOut,
  useAnimatedProps,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

import { ThemedText } from '@/components/themed-text';
import { Fonts, Spacing } from '@/constants/theme';
import { useReducedMotion } from '@/hooks/use-reduced-motion';
import { useTheme } from '@/hooks/use-theme';
import {
  dueDateValue,
  formatDueDate,
  isDueDateOverdue,
  parseDueDateInput,
  type TodoItem,
  type TodoUpdate,
} from '@/lib/todo-types';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const AnimatedPath = Animated.createAnimatedComponent(Path);
const SCRIBBLE_PATH =
  'M 10 16.91 s 79.8 -11.36 98.1 -11.34 c 22.2 0.02 -47.82 14.25 -33.39 22.02 c 12.61 6.77 124.18 -27.98 133.31 -17.28 c 7.52 8.38 -26.8 20.02 4.61 22.05 c 24.55 1.93 113.37 -20.36 113.37 -20.36';
const SCRIBBLE_LENGTH = 360;

type TodoRowProps = {
  todo: TodoItem;
  isDragging?: boolean;
  onToggle(id: string): Promise<void>;
  onDelete(id: string): Promise<void>;
  onUpdate(id: string, patch: TodoUpdate): Promise<void>;
};
function TodoRowBase({ todo, isDragging = false, onToggle, onDelete, onUpdate }: TodoRowProps) {
  const theme = useTheme();
  const reduceMotion = useReducedMotion();
  const checked = useSharedValue(todo.completed ? 1 : 0);
  const pressed = useSharedValue(0);
  const [titleWidth, setTitleWidth] = useState(0);
  const [isEditing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState(todo.title);
  const [draftNotes, setDraftNotes] = useState(todo.notes ?? '');
  const [draftDue, setDraftDue] = useState(dueDateValue(todo.due));
  const [dueError, setDueError] = useState<string | null>(null);
  const [isSaving, setSaving] = useState(false);
  const grabCursor =
    Platform.OS === 'web' ? ({ cursor: isDragging ? 'grabbing' : 'grab' } as unknown as ViewStyle) : null;

  useEffect(() => {
    checked.value = reduceMotion
      ? withTiming(todo.completed ? 1 : 0, { duration: 0 })
      : withTiming(todo.completed ? 1 : 0, { duration: 260 });
  }, [checked, reduceMotion, todo.completed]);

  const rowMotionStyle = useAnimatedStyle(() => ({
    opacity: 1 - pressed.value * 0.12,
    transform: [{ scale: reduceMotion ? 1 : 1 - pressed.value * 0.006 }],
  }));
  const checkMotionStyle = useAnimatedStyle(() => ({
    opacity: 0.45 + checked.value * 0.55,
    transform: [{ scale: reduceMotion ? 1 : 0.96 + checked.value * 0.04 }],
  }));
  const textMotionStyle = useAnimatedStyle(() => ({
    opacity: 1 - checked.value * 0.3,
  }));
  const scribbleStyle = useAnimatedStyle(() => ({
    opacity: checked.value,
  }));
  const scribbleProps = useAnimatedProps(() => ({
    strokeDashoffset: SCRIBBLE_LENGTH * (1 - checked.value),
  }));
  const scribbleWidth = Math.min(Math.max(titleWidth + 8, 40), 260);

  // One tap used to delete immediately with no way back (permanent when
  // Google Tasks is not connected). Ask first with the native dialog:
  // no new dependency, and it looks right on iOS and Android. On web
  // react-native-web maps this to the browser's confirm dialog.
  const confirmDelete = () => {
    Alert.alert(`Delete "${todo.title}"?`, 'This task will be deleted.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void onDelete(todo.id);
        },
      },
    ]);
  };

  function startEditing() {
    setDraftTitle(todo.title);
    setDraftNotes(todo.notes ?? '');
    setDraftDue(dueDateValue(todo.due));
    setDueError(null);
    setEditing(true);
  }

  function cancelEditing() {
    setEditing(false);
    setDueError(null);
  }

  async function saveEditing() {
    const parsedDue = parseDueDateInput(draftDue);

    if (!parsedDue.valid) {
      setDueError('Use a date like 2026-12-31, or leave it blank.');
      return;
    }

    if (!draftTitle.trim() || isSaving) {
      return;
    }

    setSaving(true);
    try {
      await onUpdate(todo.id, {
        title: draftTitle,
        notes: draftNotes,
        due: parsedDue.due,
      });
      setEditing(false);
      setDueError(null);
    } finally {
      setSaving(false);
    }
  }

  const formattedDue = formatDueDate(todo.due);
  const overdue = !todo.completed && isDueDateOverdue(todo.due);
  const dueLabel = formattedDue ? `${overdue ? 'Overdue · ' : 'Due '}${formattedDue}` : null;
  const canSave = draftTitle.trim().length > 0 && !isSaving;

  return (
    <Animated.View
      entering={reduceMotion ? undefined : FadeIn.duration(90)}
      exiting={reduceMotion ? undefined : FadeOut.duration(70)}>
      <Animated.View
        style={[
          styles.row,
          {
            backgroundColor: theme.backgroundElement,
            borderColor: isDragging ? theme.textSecondary : theme.border,
            shadowColor: theme.shadow,
            elevation: isDragging ? 4 : 0,
          },
          isDragging && styles.draggingRow,
          isEditing && styles.editingRow,
          rowMotionStyle,
        ]}>
        <View style={[styles.toggleArea, isEditing && styles.editingToggleArea]}>
          <AnimatedPressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked: todo.completed }}
            disabled={isEditing}
            onPress={() => onToggle(todo.id)}
            onPressIn={() => {
              pressed.value = withSpring(1, { duration: reduceMotion ? 0 : 120, dampingRatio: 1 });
            }}
            onPressOut={() => {
              pressed.value = withSpring(0, { duration: reduceMotion ? 0 : 140, dampingRatio: 1 });
            }}
            style={[styles.checkboxPressable, grabCursor]}>
            <Animated.View
              style={[
                styles.checkbox,
                {
                  borderColor: todo.completed ? theme.accent : theme.textSecondary,
                  backgroundColor: todo.completed ? theme.accent : 'transparent',
                },
                checkMotionStyle,
              ]}>
              {todo.completed && <ThemedText style={[styles.checkmark, { color: theme.background }]}>✓</ThemedText>}
            </Animated.View>
          </AnimatedPressable>

          {isEditing ? (
            <View style={styles.editor}>
              <TextInput
                accessibilityLabel="Task title"
                autoFocus
                value={draftTitle}
                onChangeText={setDraftTitle}
                onSubmitEditing={saveEditing}
                placeholder="Task title"
                placeholderTextColor={theme.textSecondary}
                returnKeyType="done"
                multiline
                style={[styles.titleInput, { color: theme.text, borderColor: theme.border }]}
              />
              <TextInput
                accessibilityLabel="Task notes"
                value={draftNotes}
                onChangeText={setDraftNotes}
                placeholder="Add notes"
                placeholderTextColor={theme.textSecondary}
                multiline
                style={[styles.notesInput, { color: theme.text, borderColor: theme.border }]}
              />
              <TextInput
                accessibilityLabel="Due date"
                value={draftDue}
                onChangeText={(value) => {
                  setDraftDue(value);
                  setDueError(null);
                }}
                placeholder="Due date (YYYY-MM-DD)"
                placeholderTextColor={theme.textSecondary}
                autoCapitalize="none"
                autoCorrect={false}
                style={[styles.dueInput, { color: theme.text, borderColor: theme.border }]}
              />
              {dueError && (
                <ThemedText type="small" style={[styles.dueError, { color: theme.danger }]}>
                  {dueError}
                </ThemedText>
              )}
              <View style={styles.editorActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Cancel editing"
                  hitSlop={8}
                  onPress={cancelEditing}
                  style={({ pressed: cancelPressed }) => [
                    styles.editorButton,
                    cancelPressed && styles.removePressed,
                  ]}>
                  <ThemedText type="small" themeColor="textSecondary">
                    Cancel
                  </ThemedText>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Save task"
                  disabled={!canSave}
                  hitSlop={8}
                  onPress={saveEditing}
                  style={({ pressed: savePressed }) => [
                    styles.editorButton,
                    savePressed && styles.removePressed,
                    !canSave && styles.saveDisabled,
                  ]}>
                  <ThemedText type="smallBold">Save</ThemedText>
                </Pressable>
              </View>
            </View>
          ) : (
            <Animated.View style={[styles.titleContainer, textMotionStyle]}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Edit ${todo.title}`}
                accessibilityHint="Opens the editor for the title, notes, and due date"
                onPress={startEditing}
                style={grabCursor ?? undefined}>
                <ThemedText
                  numberOfLines={1}
                  onLayout={(event: LayoutChangeEvent) => {
                    setTitleWidth(event.nativeEvent.layout.width);
                  }}
                  style={styles.title}
                  themeColor={todo.completed ? 'textSecondary' : 'text'}>
                  {todo.title}
                </ThemedText>
              </Pressable>
              {dueLabel && (
                <ThemedText
                  type="small"
                  numberOfLines={1}
                  style={[styles.dueLabel, { color: overdue ? theme.danger : theme.textSecondary }]}>
                  {dueLabel}
                </ThemedText>
              )}
              {todo.notes ? (
                <ThemedText type="small" numberOfLines={2} themeColor="textSecondary" style={styles.notesPreview}>
                  {todo.notes}
                </ThemedText>
              ) : null}
              {titleWidth > 0 && (
                <Animated.View
                  pointerEvents="none"
                  style={[styles.scribble, { width: scribbleWidth }, scribbleStyle]}>
                  <Svg width="100%" height="24" viewBox="0 0 340 32" preserveAspectRatio="none">
                    <AnimatedPath
                      animatedProps={scribbleProps}
                      d={SCRIBBLE_PATH}
                      vectorEffect="non-scaling-stroke"
                      stroke={theme.text}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeMiterlimit={10}
                      strokeDasharray={SCRIBBLE_LENGTH}
                      transform="translate(0 7) scale(1 0.58)"
                      fill="none"
                    />
                  </Svg>
                </Animated.View>
              )}
            </Animated.View>
          )}
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Remove ${todo.title}`}
          hitSlop={12}
          onPress={confirmDelete}
          style={({ pressed: removePressed }) => [
            styles.removeButton,
            removePressed && styles.removePressed,
            grabCursor,
          ]}>
          <ThemedText type="small" themeColor="textSecondary">
            Delete
          </ThemedText>
        </Pressable>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 68,
    borderWidth: 1,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingHorizontal: Spacing.three,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 1,
    shadowRadius: 3,
  },
  draggingRow: {
    shadowOpacity: 0.14,
    shadowRadius: 12,
  },
  editingRow: {
    alignItems: 'flex-start',
    paddingVertical: Spacing.two,
  },
  toggleArea: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    minHeight: 66,
  },
  editingToggleArea: {
    alignItems: 'flex-start',
    paddingTop: Spacing.two,
  },
  checkboxPressable: {
    minHeight: 44,
    justifyContent: 'center',
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 5,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkmark: {
    fontSize: 13,
    lineHeight: 18,
  },
  titleContainer: {
    flex: 1,
    justifyContent: 'center',
  },
  title: {
    alignSelf: 'flex-start',
    fontFamily: Fonts.sansMedium,
    fontSize: 16,
    lineHeight: 24,
    maxWidth: '100%',
  },
  dueLabel: {
    marginTop: Spacing.half,
  },
  notesPreview: {
    marginTop: Spacing.half,
  },
  scribble: {
    position: 'absolute',
    left: -2,
    top: 0,
    height: 24,
  },
  editor: {
    flex: 1,
    gap: Spacing.two,
  },
  titleInput: {
    fontFamily: Fonts.sansMedium,
    fontSize: 16,
    lineHeight: 24,
    borderBottomWidth: 1,
    paddingVertical: Spacing.one,
  },
  notesInput: {
    fontFamily: Fonts.sans,
    fontSize: 14,
    lineHeight: 20,
    minHeight: 40,
    borderBottomWidth: 1,
    paddingVertical: Spacing.one,
  },
  dueInput: {
    fontFamily: Fonts.sans,
    fontSize: 14,
    lineHeight: 20,
    borderBottomWidth: 1,
    paddingVertical: Spacing.one,
  },
  dueError: {
    marginTop: -Spacing.one,
  },
  editorActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: Spacing.two,
  },
  editorButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: Spacing.two,
  },
  saveDisabled: {
    opacity: 0.4,
  },
  removeButton: {
    minHeight: 44,
    justifyContent: 'center',
    paddingLeft: Spacing.two,
    paddingRight: Spacing.one,
  },
  removePressed: {
    opacity: 0.5,
  },
});

export const TodoRow = memo(TodoRowBase);
