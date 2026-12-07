import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
    Platform,
    StyleSheet,
    View,
    type LayoutChangeEvent,
    type ViewStyle,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
    runOnJS,
    scrollTo,
    useAnimatedStyle,
    useFrameCallback,
    useSharedValue,
    withSpring,
    type AnimatedRef,
    type SharedValue,
} from "react-native-reanimated";

import { TodoRow } from "@/components/todo-row";
import { Spacing } from "@/constants/theme";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import type { TodoItem, TodoUpdate } from "@/lib/todo-types";

const GAP = Spacing.two;
const FALLBACK_ITEM_HEIGHT = 68;
const LONG_PRESS_MS = 180;
// Subtle lift while dragging: the row grows by 4% (scale 1.04 at full lift).
// The lift shared value already springs 0 -> 1 on drag start, so this is
// the only value that was keeping the animation dead (it used to be 0.0).
const LIFT_SCALE = 0.04;

// Auto-scroll while dragging: when the dragged row's centre comes within
// this distance (px) of the top/bottom edge of the visible viewport, the
// list scrolls toward that edge. Speed ramps from 0 at the inner edge of
// the zone to AUTO_SCROLL_MAX_SPEED right at the viewport edge, so the
// row can be carried across the fold and dropped anywhere in a long list.
const AUTO_SCROLL_EDGE = 72;
const AUTO_SCROLL_MAX_SPEED = 640; // px per second, at the viewport edge

const LAYOUT_SPRING = { duration: 150, dampingRatio: 0.9 };
const LIFT_SPRING = { duration: 100, dampingRatio: 1 };

/**
 * Everything the draggable list needs to auto-scroll its parent
 * ScrollView while a drag is in progress. All values are Reanimated
 * shared values / an animated ref, so the drag worklets can read and
 * scroll without crossing to the JS thread every frame. The props are
 * optional: without them the list behaves exactly as before (no
 * auto-scroll), which keeps the component usable outside the main
 * screen.
 */
type DragScrollState = {
  scrollRef: AnimatedRef<Animated.ScrollView>;
  scrollY: SharedValue<number>;
  viewportHeight: SharedValue<number>;
  contentHeight: SharedValue<number>;
};

type DraggableTodoListProps = {
  todos: TodoItem[];
  onToggle(id: string): Promise<void>;
  onDelete(id: string): Promise<void>;
  onUpdate(id: string, patch: TodoUpdate): Promise<void>;
  onReorder(orderedIds: string[]): Promise<void>;
  scrollRef?: DragScrollState["scrollRef"];
  scrollY?: DragScrollState["scrollY"];
  viewportHeight?: DragScrollState["viewportHeight"];
  contentHeight?: DragScrollState["contentHeight"];
};

type ItemProps = {
  todo: TodoItem;
  index: number;
  targetY: number;
  bounds: SharedValue<number[]>;
  /** Content-space Y of the top of the list inside the ScrollView. */
  listTop: SharedValue<number>;
  scrollState?: DragScrollState;
  reduceMotion: boolean;
  onMeasure(id: string, height: number): void;
  onToggle(id: string): Promise<void>;
  onDelete(id: string): Promise<void>;
  onUpdate(id: string, patch: TodoUpdate): Promise<void>;
  onMove(id: string, toIndex: number): void;
  onDragEnd(): void;
};

type Override = { base: string; order: string[] };

function moveItem<T>(items: T[], from: number, to: number) {
  const next = [...items];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

function DraggableTodoItemBase({
  todo,
  index,
  targetY,
  bounds,
  listTop,
  scrollState,
  reduceMotion,
  onMeasure,
  onToggle,
  onDelete,
  onUpdate,
  onMove,
  onDragEnd,
}: ItemProps) {
  const y = useSharedValue(targetY);
  const target = useSharedValue(targetY);
  const startY = useSharedValue(0);
  const curIndex = useSharedValue(index);
  const height = useSharedValue(FALLBACK_ITEM_HEIGHT);
  const active = useSharedValue(false);
  const lift = useSharedValue(0);
  // Content-space px the list has auto-scrolled since this drag started.
  // The row's content Y must grow by exactly that amount or the row
  // would drift away from the finger as the content scrolls under it.
  const scrollComp = useSharedValue(0);
  const lastTranslationY = useSharedValue(0);
  // Last scroll offset we asked scrollTo() for. Tracked separately from
  // scrollState.scrollY (which only updates when the native scroll event
  // arrives) so the compensation never double-counts a lagging event.
  const requestedScrollY = useSharedValue(0);
  const [isDragging, setDragging] = useState(false);

  useEffect(() => {
    target.set(targetY);
    if (active.get()) return;
    curIndex.set(index);
    y.set(reduceMotion ? targetY : withSpring(targetY, LAYOUT_SPRING));
  }, [targetY, index, reduceMotion, target, active, curIndex, y]);

  // Shared by the gesture handler and the auto-scroll frame callback:
  // move the row to a content-space Y and reorder when its centre
  // crosses another row's bounds.
  const applyDragY = (nextY: number) => {
    "worklet";
    y.set(nextY);

    const b = bounds.get();
    if (b.length < 2) return;
    const center = nextY + height.get() / 2;
    let next = b.length - 2;
    for (let i = 0; i < b.length - 1; i += 1) {
      if (center < b[i + 1]) {
        next = i;
        break;
      }
    }

    if (next !== curIndex.get()) {
      curIndex.set(next);
      runOnJS(onMove)(todo.id, next);
    }
  };

  // Runs every frame while a drag is active (started/stopped from the
  // gesture callbacks below). Scrolling only happens here — not in
  // onUpdate — so the list keeps scrolling even while the finger is held
  // still near an edge, and the speed stays frame-rate independent.
  const frameCallback = useFrameCallback(
    (frameInfo) => {
      if (!active.get() || !scrollState) return;
      const viewportHeight = scrollState.viewportHeight.get();
      const contentHeight = scrollState.contentHeight.get();
      if (viewportHeight <= 0 || contentHeight <= viewportHeight) return;
      const maxScroll = contentHeight - viewportHeight;

      const centerY = y.get() + height.get() / 2;
      const viewportY = listTop.get() + centerY - scrollState.scrollY.get();
      let velocity = 0; // px per second; positive scrolls down
      if (viewportY < AUTO_SCROLL_EDGE) {
        velocity =
          -AUTO_SCROLL_MAX_SPEED *
          (1 - Math.max(viewportY, 0) / AUTO_SCROLL_EDGE);
      } else if (viewportY > viewportHeight - AUTO_SCROLL_EDGE) {
        velocity =
          AUTO_SCROLL_MAX_SPEED *
          (1 -
            (viewportHeight - Math.min(viewportY, viewportHeight)) /
              AUTO_SCROLL_EDGE);
      }
      if (velocity === 0) return;

      const dt = Math.min(
        (frameInfo.timeSincePreviousFrame ?? 16.7) / 1000,
        0.05,
      );
      const nextScroll = Math.min(
        Math.max(requestedScrollY.get() + velocity * dt, 0),
        maxScroll,
      );
      const delta = nextScroll - requestedScrollY.get();
      if (delta === 0) return;

      requestedScrollY.set(nextScroll);
      scrollComp.set(scrollComp.get() + delta);
      scrollTo(scrollState.scrollRef, 0, nextScroll, false);
      applyDragY(startY.get() + lastTranslationY.get() + scrollComp.get());
    },
    false,
  );

  const pan = Gesture.Pan()
    .activateAfterLongPress(LONG_PRESS_MS)
    .onStart(() => {
      active.set(true);
      startY.set(y.get());
      scrollComp.set(0);
      lastTranslationY.set(0);
      if (scrollState) {
        requestedScrollY.set(scrollState.scrollY.get());
        // setActive is plain JS (it schedules onto the UI thread
        // itself), so it has to cross via runOnJS from this worklet.
        runOnJS(frameCallback.setActive)(true);
      }
      lift.set(reduceMotion ? 0 : withSpring(1, LIFT_SPRING));
      runOnJS(setDragging)(true);
    })
    .onUpdate((e) => {
      lastTranslationY.set(e.translationY);
      applyDragY(startY.get() + e.translationY + scrollComp.get());
    })
    .onFinalize(() => {
      if (!active.get()) return;
      active.set(false);
      if (scrollState) runOnJS(frameCallback.setActive)(false);
      lift.set(reduceMotion ? 0 : withSpring(0, LIFT_SPRING));
      runOnJS(onDragEnd)();
      y.set(
        withSpring(target.get(), LAYOUT_SPRING, () => {
          runOnJS(setDragging)(false);
        }),
      );
    });

  // No opacity animation: it forces an offscreen layer on Android -> jagged rounded corners.
  const animatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: y.get() },
      { scale: 1 + lift.get() * LIFT_SCALE },
    ],
  }));

  const grabCursor =
    Platform.OS === "web"
      ? ({ cursor: isDragging ? "grabbing" : "grab" } as unknown as ViewStyle)
      : null;

  return (
    <GestureDetector gesture={pan}>
      <Animated.View
        onLayout={(event: LayoutChangeEvent) => {
          const h = event.nativeEvent.layout.height;
          height.set(h);
          onMeasure(todo.id, h);
        }}
        style={[
          styles.item,
          isDragging && styles.dragging,
          grabCursor,
          animatedStyle,
        ]}
      >
        <TodoRow
          isDragging={isDragging}
          todo={todo}
          onToggle={onToggle}
          onDelete={onDelete}
          onUpdate={onUpdate}
        />
      </Animated.View>
    </GestureDetector>
  );
}

const DraggableTodoItem = memo(DraggableTodoItemBase);

export function DraggableTodoList({
  todos,
  onToggle,
  onDelete,
  onUpdate,
  onReorder,
  scrollRef,
  scrollY,
  viewportHeight,
  contentHeight,
}: DraggableTodoListProps) {
  const reduceMotion = useReducedMotion();
  const [heights, setHeights] = useState<Record<string, number>>({});
  const [override, setOverride] = useState<Override | null>(null);
  // Content-space Y of this list's top edge inside the ScrollView, so a
  // dragged row can tell where it sits in the visible viewport.
  const listTop = useSharedValue(0);
  // Group the scroll props once: a fresh object every render would
  // break the draggable rows' memo(). All four must be present for
  // auto-scroll; otherwise the list drags exactly as before.
  const scrollState = useMemo<DragScrollState | undefined>(
    () =>
      scrollRef && scrollY && viewportHeight && contentHeight
        ? { scrollRef, scrollY, viewportHeight, contentHeight }
        : undefined,
    [scrollRef, scrollY, viewportHeight, contentHeight],
  );

  const todoIds = useMemo(() => todos.map((t) => t.id), [todos]);
  const baseKey = useMemo(() => todoIds.join("|"), [todoIds]);
  const byId = useMemo(() => new Map(todos.map((t) => [t.id, t])), [todos]);

  const order = useMemo(() => {
    if (
      override &&
      override.base === baseKey &&
      override.order.length === todoIds.length &&
      override.order.every((id) => byId.has(id))
    ) {
      return override.order;
    }
    return todoIds;
  }, [override, baseKey, todoIds, byId]);

  const orderRef = useRef(order);
  const baseKeyRef = useRef(baseKey);
  const onReorderRef = useRef(onReorder);
  useEffect(() => {
    orderRef.current = order;
    baseKeyRef.current = baseKey;
    onReorderRef.current = onReorder;
  });

  const { tops, boundsArr, total } = useMemo(() => {
    const tops: Record<string, number> = {};
    const boundsArr = [0];
    let acc = 0;
    order.forEach((id) => {
      tops[id] = acc;
      acc += (heights[id] ?? FALLBACK_ITEM_HEIGHT) + GAP;
      boundsArr.push(acc);
    });
    return { tops, boundsArr, total: Math.max(0, acc - GAP) };
  }, [order, heights]);

  const bounds = useSharedValue<number[]>([0]);
  useEffect(() => {
    bounds.set(boundsArr);
  }, [bounds, boundsArr]);

  const handleMeasure = useCallback((id: string, h: number) => {
    setHeights((prev) =>
      Math.abs((prev[id] ?? 0) - h) < 0.5 ? prev : { ...prev, [id]: h },
    );
  }, []);

  const handleMove = useCallback((id: string, toIndex: number) => {
    const cur = orderRef.current;
    const from = cur.indexOf(id);
    if (from < 0 || from === toIndex) return;
    const next = moveItem(cur, from, toIndex);
    orderRef.current = next;
    setOverride({ base: baseKeyRef.current, order: next });
  }, []);

  const handleDragEnd = useCallback(() => {
    const next = orderRef.current;
    if (next.join("|") === baseKeyRef.current) return;
    onReorderRef.current(next).catch(() => setOverride(null));
  }, []);

  return (
    <View
      style={[styles.list, { height: total }]}
      onLayout={(event: LayoutChangeEvent) => {
        listTop.set(event.nativeEvent.layout.y);
      }}
    >
      {order.map((id, index) => {
        const todo = byId.get(id);
        if (!todo) return null;
        return (
          <DraggableTodoItem
            key={id}
            todo={todo}
            index={index}
            targetY={tops[id]}
            bounds={bounds}
            listTop={listTop}
            scrollState={scrollState}
            reduceMotion={reduceMotion}
            onMeasure={handleMeasure}
            onToggle={onToggle}
            onDelete={onDelete}
            onUpdate={onUpdate}
            onMove={handleMove}
            onDragEnd={handleDragEnd}
          />
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: {
    position: "relative",
    marginBottom: Spacing.four,
  },
  item: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
  },
  dragging: {
    zIndex: 10,
  },
});
