// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/aeolia/dist/chunks/rolldown-runtime-D5XNteaC.js
var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, `name`, { value, configurable: true });

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/aeolia/dist/chunks/api-7aCJHJHt.js
function isObject(value) {
  return typeof value == `object` && !!value || typeof value == `function`;
}
function isAbortSignal(value) {
  if (!isObject(value))
    return false;
  let signal = value;
  return typeof signal.aborted == `boolean` && (signal.onabort === null || typeof signal.onabort == `function`) && typeof signal.addEventListener == `function` && typeof signal.removeEventListener == `function` && typeof signal.dispatchEvent == `function` && typeof signal.throwIfAborted == `function`;
}
function isPromiseLike(value) {
  return isObject(value) ? typeof value.then == `function` : false;
}
function addSignalAbort(signalToWatch, controller) {
  if (signalToWatch === undefined)
    return () => {
      return;
    };
  let abort = () => controller.abort();
  return signalToWatch.aborted ? controller.abort() : signalToWatch.addEventListener(`abort`, abort, { once: true }), () => signalToWatch.removeEventListener(`abort`, abort);
}
var Fault = class extends Error {
  kind;
  involved;
  constructor(kind, involved = []) {
    let names = [...involved], suffix = names.length === 0 ? `` : `: ${names.join(`, `)}`;
    super(`${kind}${suffix}`), this.name = `Fault`, this.kind = kind, this.involved = Object.freeze(names), Object.setPrototypeOf(this, new.target.prototype);
  }
};
var readableBrand = Symbol(`aeolia.readable`);
var watched = Symbol(`Signal.subtle.watched`);
var unwatched = Symbol(`Signal.subtle.unwatched`);
function isSignalOptions(value) {
  if (!isObject(value) || typeof value == `function` || Array.isArray(value))
    return false;
  let options = value;
  return (options.equals === undefined || typeof options.equals == `function`) && (options.label === undefined || typeof options.label == `string`) && (options[watched] === undefined || typeof options[watched] == `function`) && (options[unwatched] === undefined || typeof options[unwatched] == `function`);
}
var nodeByReadable = /* @__PURE__ */ new WeakMap;
var watcherNodes = /* @__PURE__ */ new WeakSet;
var sourceNodesByWatcher = /* @__PURE__ */ new WeakMap;
var watcherStates = /* @__PURE__ */ new WeakMap;
var observerStates = /* @__PURE__ */ new WeakMap;
var anonymousReadableId = 0;
var trackingStack = [];
var trackingSuppressed = 0;
var predictionReadRefusalDepth = 0;
var stalenessWalkDepth = 0;
var activeWalk;
var helperNotificationDepth = 0;
var canonicalNotificationDepth = 0;
var subscriptionDeliveryDepth = 0;
var observerNotificationDepth = 0;
var writeRefusalDepth = 0;
var propagation = { pendingSeeds: /* @__PURE__ */ new Set, batchSeeds: /* @__PURE__ */ new Set, inProgress: false, batchDepth: 0 };
var pendingObserverNotifications = /* @__PURE__ */ new Set;
var afterPropagationQueue = /* @__PURE__ */ new Set;
function isReadable(value) {
  return isObject(value) && value[readableBrand] === true;
}
function nodeFor(readable) {
  if (!isReadable(readable))
    throw TypeError(`The value is not an Aeolia readable`);
  let node = nodeByReadable.get(readable);
  if (node === undefined)
    throw TypeError(`The value is not an Aeolia readable`);
  return node;
}
function watcherReadFault(node) {
  return new Fault(`watcher-read`, [node.name]);
}
function watcherWriteFault(node) {
  return new Fault(`watcher-write`, [node.name]);
}
function writeForbiddenFault(node) {
  return new Fault(`write-forbidden`, [node.name]);
}
function ensureReadableOperationAllowed(node) {
  if (helperNotificationDepth > 0 || canonicalNotificationDepth > 0 || observerNotificationDepth > 0)
    throw watcherReadFault(node);
  if (predictionReadRefusalDepth > 0)
    throw new Fault(`prediction`, [node.name]);
}
function recordDependency(node) {
  let frame = trackingStack[trackingStack.length - 1];
  return frame === undefined || trackingSuppressed > 0 || frame.dependencySet.has(node) || (frame.dependencySet.add(node), frame.dependencies.push(node), frame.dependencyTokens.set(node, node.token)), frame;
}
function checkGraph(node, frame) {
  if (!(frame === undefined || trackingSuppressed > 0 || node.graphId === undefined)) {
    if (frame.graphId === undefined)
      frame.graphId = node.graphId;
    else if (frame.graphId !== node.graphId)
      throw new Fault(`cross-graph`, [frame.graphId, node.graphId]);
  }
}
function notifyRead(node, operation) {
  if (!(stalenessWalkDepth > 0) && node.readObservers.size !== 0)
    for (let observer of node.readObservers)
      observer(operation);
}
function cycleFault(node) {
  let index = -1;
  for (let i = 0;i < trackingStack.length; i++)
    if (trackingStack[i].owner === node) {
      index = i;
      break;
    }
  let cycleFrames = index < 0 ? trackingStack : trackingStack.slice(index), involved = /* @__PURE__ */ new Set;
  for (let i = 0;i < cycleFrames.length; i++) {
    let owner = cycleFrames[i].owner, name = `name` in owner ? owner.name : `observer`;
    involved.has(name) || involved.add(name);
  }
  return involved.size === 0 && involved.add(node.name), new Fault(`cycle`, [...involved]);
}
function addLiveEdge(source, dependent) {
  let count = source.dependents.get(dependent) ?? 0;
  source.dependents.set(dependent, count + 1), source.liveDependentRefs += 1, !source.live && source.watcherRefs + source.liveDependentRefs > 0 && activate(source);
}
function attachObserver(state, node) {
  node.observers.has(state) || (node.observers.add(state), node.watcherRefs += 1, node.live || activate(node));
}
function detachObserver(state, node) {
  node.observers.delete(state) && (node.watcherRefs = Math.max(0, node.watcherRefs - 1), node.live && node.watcherRefs + node.liveDependentRefs === 0 && deactivate(node));
}
function replaceObserverDependencies(state, next, tokens) {
  let previous = new Set(state.dependencies), incoming = new Set(next);
  state.dependencies = next, state.dependencyTokens = new Map(tokens);
  for (let dependency of previous)
    incoming.has(dependency) || detachObserver(state, dependency);
  for (let dependency of next)
    previous.has(dependency) || attachObserver(state, dependency);
}
function removeLiveEdge(source, dependent) {
  let count = source.dependents.get(dependent);
  count !== undefined && (count <= 1 ? source.dependents.delete(dependent) : source.dependents.set(dependent, count - 1), source.liveDependentRefs = Math.max(0, source.liveDependentRefs - 1), source.live && source.watcherRefs + source.liveDependentRefs === 0 && deactivate(source));
}
var lifecycleErrors;
function withLifecycleErrors(run) {
  let outer = lifecycleErrors === undefined;
  outer && (lifecycleErrors = []);
  let result, primary, failed = false;
  try {
    result = run();
  } catch (error) {
    failed = true, primary = error;
  }
  if (!outer) {
    if (failed)
      throw primary;
    return result;
  }
  let errors = lifecycleErrors ?? [];
  if (lifecycleErrors = undefined, failed)
    throw errors.length > 0 && throwOrAggregate([...errors, primary]), primary;
  return errors.length > 0 && throwOrAggregate(errors), result;
}
function invokeLifecycle(node, callback) {
  if (callback !== undefined)
    try {
      callback.call(node.api);
    } catch (error) {
      if (lifecycleErrors === undefined)
        throw error;
      lifecycleErrors.push(error);
    }
}
function notifyLiveness(node, live) {
  for (let observer of node.livenessObservers)
    try {
      observer(live);
    } catch {}
}
function activate(node) {
  if (!node.live && (node.live = true, invokeLifecycle(node, node.watchedCallback), notifyLiveness(node, true), node.kind === `computed`))
    for (let dependency of node.dependencies)
      dependency !== node && addLiveEdge(dependency, node);
}
function deactivate(node) {
  if (node.live) {
    if (node.live = false, node.kind === `computed`) {
      for (let dependency of node.dependencies)
        dependency !== node && removeLiveEdge(dependency, node);
      node.marked = false;
    }
    invokeLifecycle(node, node.unwatchedCallback), notifyLiveness(node, false);
  }
}
function replaceDependencies(node, next) {
  let previous = new Set(node.dependencies), incoming = new Set(next);
  if (node.dependencies = next, node.dependencyTokens = new Map(next.map((dependency) => [dependency, dependency.token])), node.live) {
    for (let dependency of previous)
      !incoming.has(dependency) && dependency !== node && removeLiveEdge(dependency, node);
    for (let dependency of next)
      !previous.has(dependency) && dependency !== node && addLiveEdge(dependency, node);
  }
}
function throwOrAggregate(errors) {
  if (errors.length !== 0)
    throw errors.length === 1 ? errors[0] : AggregateError(errors, `Aeolia propagation failed`);
}
function ensureFreshNode(node) {
  node.kind === `computed` && ensureFreshComputed(node);
}
function withWalk(run) {
  let root = activeWalk === undefined;
  root && (activeWalk = /* @__PURE__ */ new Set), stalenessWalkDepth += 1;
  try {
    return run();
  } finally {
    --stalenessWalkDepth, root && (activeWalk = undefined);
  }
}
function dependenciesChanged(dependencies, dependencyTokens) {
  return withWalk(() => {
    for (let dependency of dependencies) {
      if (activeWalk?.has(dependency)) {
        if (dependency.token !== dependencyTokens.get(dependency))
          return true;
        continue;
      }
      activeWalk?.add(dependency);
      let recordedToken = dependencyTokens.get(dependency), previousSuppressed = trackingSuppressed;
      trackingSuppressed += 1;
      try {
        ensureFreshNode(dependency);
      } catch {
        if (dependency.token !== recordedToken)
          return true;
        continue;
      } finally {
        trackingSuppressed = previousSuppressed;
      }
      if (dependency.token !== recordedToken)
        return true;
    }
    return false;
  });
}
function dependencyChanged(node) {
  return dependenciesChanged(node.dependencies, node.dependencyTokens);
}
function ensureFreshComputed(node) {
  if (node.computing)
    throw cycleFault(node);
  if (node.hasRun) {
    if (node.live) {
      if (!node.marked && propagation.pendingSeeds.size === 0) {
        if (node.hasError)
          throw node.error;
        return;
      }
      if (!dependencyChanged(node)) {
        if (node.marked = false, node.hasError)
          throw node.error;
        return;
      }
    } else if (!dependencyChanged(node)) {
      if (node.hasError)
        throw node.error;
      return;
    }
  }
  if (recompute(node), node.hasError)
    throw node.error;
}
function recompute(node) {
  let frame = { owner: node, dependencies: [], dependencySet: /* @__PURE__ */ new Set, dependencyTokens: /* @__PURE__ */ new Map, ...node.explicitGraphId === undefined ? {} : { graphId: node.explicitGraphId } }, { hasValue: hadValue, value: previous } = node;
  node.computing = true, trackingStack.push(frame);
  let result, thrown, succeeded = false, changed = true, previousTrackingSuppressed = trackingSuppressed;
  trackingSuppressed = 0;
  try {
    result = node.compute.call(node.api), isPromiseLike(result) ? thrown = new Fault(`async-compute`, [node.name]) : (succeeded = true, hadValue && (changed = !node.equals.call(node.api, previous, result)));
  } catch (error) {
    thrown = error;
  } finally {
    if (trackingStack[trackingStack.length - 1] === frame)
      trackingStack.pop();
    else {
      let frameIndex = trackingStack.indexOf(frame);
      frameIndex >= 0 && trackingStack.splice(frameIndex, 1);
    }
    trackingSuppressed = previousTrackingSuppressed, node.computing = false;
  }
  if (replaceDependencies(node, frame.dependencies), node.explicitGraphId === undefined && (node.graphId = frame.graphId), node.hasRun = true, node.marked = false, !succeeded || thrown != null) {
    node.hasValue = succeeded && hadValue, node.hasError = true, node.error = thrown, node.token += 1;
    return;
  }
  node.hasValue = true, node.hasError = false, node.error = undefined, node.value = result, (!hadValue || changed) && (node.token += 1);
}
function readNode(node, shouldTrack) {
  ensureReadableOperationAllowed(node);
  let frame = shouldTrack ? recordDependency(node) : trackingStack[trackingStack.length - 1];
  if (notifyRead(node, shouldTrack ? `get` : `peek`), node.kind === `signal`)
    return checkGraph(node, frame), node.value;
  if (node.computing)
    throw cycleFault(node);
  try {
    ensureFreshComputed(node);
  } finally {
    checkGraph(node, frame), frame !== undefined && node.kind === `computed` && frame.dependencyTokens.set(node, node.token);
  }
  if (node.hasError)
    throw node.error;
  return node.value;
}
function markFrom(seeds) {
  let queue = [...seeds], visited = /* @__PURE__ */ new Set, reached = /* @__PURE__ */ new Set, canonical = /* @__PURE__ */ new Set, subscriptions, queueIndex = 0;
  for (;queueIndex < queue.length; ) {
    let current = queue[queueIndex++];
    if (visited.has(current))
      continue;
    visited.add(current);
    let becameMarked = current.kind === `computed` && !current.marked;
    becameMarked && (current.marked = true);
    for (let watcher of current.watchers)
      watcher.active && reached.add(watcher);
    let currentSubscriptions = current.subscriptions;
    if (currentSubscriptions !== undefined)
      for (let subscription of currentSubscriptions)
        subscription.active && (subscriptions ??= /* @__PURE__ */ new Set).add(subscription);
    for (let watcher of current.canonicalWatchers)
      (current.kind === `signal` || becameMarked) && (markCanonicalPending(watcher, current), canonical.add(watcher));
    for (let observer of current.observers)
      observer.active && !observer.pending && (observer.pending = true, pendingObserverNotifications.add(observer));
    for (let dependent of current.dependents.keys())
      queue.push(dependent);
  }
  return { helperWatchers: [...reached], canonicalWatchers: canonical, ...subscriptions === undefined ? {} : { subscriptions } };
}
function beginPropagation(seeds) {
  if (propagation.inProgress) {
    for (let seed of seeds)
      propagation.pendingSeeds.add(seed);
    return;
  }
  propagation.inProgress = true;
  let consecutiveWrites = /* @__PURE__ */ new Map, errors = [], pendingSubscriptions;
  try {
    for (let seed of seeds)
      propagation.pendingSeeds.add(seed);
    for (;propagation.pendingSeeds.size > 0 || (pendingSubscriptions?.size ?? 0) > 0 || afterPropagationQueue.size > 0 || pendingObserverNotifications.size > 0; ) {
      if (propagation.pendingSeeds.size > 0) {
        let currentSeeds = new Set(propagation.pendingSeeds);
        propagation.pendingSeeds.clear();
        let { helperWatchers, canonicalWatchers, subscriptions } = markFrom(currentSeeds);
        if (subscriptions !== undefined)
          for (let subscription of subscriptions)
            (pendingSubscriptions ??= /* @__PURE__ */ new Set).add(subscription);
        for (let watcher of helperWatchers) {
          if (!watcher.active)
            continue;
          let previousDepth = helperNotificationDepth;
          helperNotificationDepth = previousDepth + 1;
          try {
            watcher.observer();
          } catch (error) {
            errors.push(error);
          } finally {
            helperNotificationDepth = previousDepth;
          }
        }
        for (let watcher of canonicalWatchers)
          try {
            notifyCanonicalWatcher(watcher);
          } catch (error) {
            errors.push(error);
          }
      }
      if (pendingObserverNotifications.size > 0) {
        let observers = [...pendingObserverNotifications];
        for (let observer of observers) {
          if (!observer.active) {
            pendingObserverNotifications.delete(observer);
            continue;
          }
          let previousDepth = observerNotificationDepth;
          observerNotificationDepth = previousDepth + 1;
          try {
            observer.notifyCallback.call(observer.observer);
          } catch (error) {
            errors.push(error);
          } finally {
            observerNotificationDepth = previousDepth, pendingObserverNotifications.delete(observer);
          }
        }
      }
      if (propagation.pendingSeeds.size === 0 && pendingSubscriptions !== undefined) {
        let settledSubscriptions = [...pendingSubscriptions];
        pendingSubscriptions = undefined;
        for (let index = 0;index < settledSubscriptions.length; index += 1) {
          let subscription = settledSubscriptions[index];
          if (subscription.active && !subscription.initializing) {
            try {
              let value = readNode(subscription.source, false);
              if (subscription.lastToken === subscription.source.token)
                continue;
              subscription.lastToken = subscription.source.token, subscriptionDeliveryDepth += 1;
              try {
                untrack(() => subscription.observer(value));
              } finally {
                --subscriptionDeliveryDepth;
              }
            } catch (error) {
              errors.push(error);
            }
            if (propagation.pendingSeeds.size > 0) {
              for (let remaining = index + 1;remaining < settledSubscriptions.length; remaining += 1)
                (pendingSubscriptions ??= /* @__PURE__ */ new Set).add(settledSubscriptions[remaining]);
              break;
            }
          }
        }
      }
      if (propagation.pendingSeeds.size === 0 && (pendingSubscriptions?.size ?? 0) === 0 && afterPropagationQueue.size > 0) {
        let callbacks = [...afterPropagationQueue];
        afterPropagationQueue.clear();
        for (let callback of callbacks)
          try {
            callback();
          } catch (error) {
            errors.push(error);
          }
      }
      let writesThisPass = new Set(propagation.pendingSeeds), nextConsecutive = /* @__PURE__ */ new Map, exceeded = false;
      for (let written of writesThisPass) {
        let count = (consecutiveWrites.get(written) ?? 0) + 1;
        nextConsecutive.set(written, count), count >= 8 && (exceeded = true);
      }
      if (consecutiveWrites = nextConsecutive, exceeded) {
        errors.push(new Fault(`propagation`, [...writesThisPass].map((node) => node.name))), propagation.pendingSeeds.clear();
        break;
      }
    }
  } finally {
    propagation.inProgress = false, propagation.pendingSeeds.clear();
  }
  throwOrAggregate(errors);
}
function invokeStateEquals(node, a, b) {
  let previousSuppressed = trackingSuppressed;
  trackingSuppressed += 1;
  try {
    return node.equals.call(node.api, a, b);
  } finally {
    trackingSuppressed = previousSuppressed;
  }
}
function writeNode(node, value) {
  if (ensureWritesAllowed(node), canonicalNotificationDepth > 0 || observerNotificationDepth > 0)
    throw watcherWriteFault(node);
  if (helperNotificationDepth > 0) {
    invokeStateEquals(node, node.value, value) || (node.value = value, node.token += 1, propagation.pendingSeeds.add(node));
    return;
  }
  if (subscriptionDeliveryDepth > 0) {
    invokeStateEquals(node, node.value, value) || (node.value = value, node.token += 1, propagation.batchDepth > 0 ? propagation.batchSeeds.add(node) : propagation.pendingSeeds.add(node));
    return;
  }
  if (!invokeStateEquals(node, node.value, value)) {
    if (node.value = value, node.token += 1, propagation.batchDepth > 0) {
      propagation.batchSeeds.add(node);
      return;
    }
    beginPropagation([node]);
  }
}
function removeSubscriptionRecord(node, record) {
  record.active = false;
  let subscriptions = node.subscriptions;
  if (subscriptions !== undefined) {
    let index = subscriptions.indexOf(record);
    index >= 0 && subscriptions.splice(index, 1), subscriptions.length === 0 && (node.subscriptions = undefined);
  }
  node.watcherRefs = Math.max(0, node.watcherRefs - 1), node.live && node.watcherRefs + node.liveDependentRefs === 0 && deactivate(node);
}
function subscribeReadable(source, observer) {
  let completed = false, node, record;
  try {
    let result = withLifecycleErrors(() => {
      let sourceNode = nodeFor(source);
      if (node = sourceNode, typeof observer != `function`)
        throw TypeError(`Subscription observer must be a function`);
      untrack(() => readNode(sourceNode, false));
      let subscription = { source: sourceNode, observer, lastToken: sourceNode.token, active: true, initializing: true };
      record = subscription, (sourceNode.subscriptions ??= []).push(subscription), sourceNode.watcherRefs += 1, sourceNode.live || activate(sourceNode);
      let initialValue = untrack(() => readNode(sourceNode, false));
      subscription.lastToken = sourceNode.token, subscriptionDeliveryDepth += 1;
      let initialFailure, failed = false;
      try {
        untrack(() => observer(initialValue));
      } catch (error) {
        failed = true, initialFailure = error;
      } finally {
        --subscriptionDeliveryDepth;
      }
      subscription.initializing = false, failed && removeSubscriptionRecord(sourceNode, subscription);
      let propagationFailure, propagationFailed = false;
      if (subscriptionDeliveryDepth === 0 && propagation.batchDepth === 0)
        try {
          beginPropagation([]);
        } catch (error) {
          propagationFailed = true, propagationFailure = error;
        }
      (failed || propagationFailed) && throwOrAggregate([...failed ? [initialFailure] : [], ...propagationFailed ? [propagationFailure] : []]);
      let unsubscribed = false;
      return () => {
        withLifecycleErrors(() => {
          unsubscribed || (unsubscribed = true, removeSubscriptionRecord(sourceNode, subscription));
        });
      };
    });
    return completed = true, result;
  } finally {
    !completed && node !== undefined && record !== undefined && record.active && removeSubscriptionRecord(node, record);
  }
}
function initializeNodeBase(api, kind, options) {
  if (!isSignalOptions(options))
    throw TypeError(`Signal options are invalid`);
  return { kind, name: options.label ?? `#${anonymousReadableId++}`, api, equals: options.equals ?? Object.is, dependents: /* @__PURE__ */ new Map, watchers: [], canonicalWatchers: /* @__PURE__ */ new Set, observers: /* @__PURE__ */ new Set, watchedCallback: options[watched], unwatchedCallback: options[unwatched], livenessObservers: /* @__PURE__ */ new Set, readObservers: /* @__PURE__ */ new Set, token: 0, liveDependentRefs: 0, watcherRefs: 0, live: false };
}
function initializeSignalNode(api, initial, options) {
  let node = { ...initializeNodeBase(api, `signal`, options), value: initial };
  return nodeByReadable.set(api, node), node;
}
function initializeComputedNode(api, compute, options) {
  if (typeof compute != `function`)
    throw TypeError(`Computed callback must be a function`);
  let node = { ...initializeNodeBase(api, `computed`, options), compute, dependencies: [], dependencyTokens: /* @__PURE__ */ new Map, hasRun: false, hasValue: false, hasError: false, value: undefined, error: undefined, computing: false, marked: false };
  return nodeByReadable.set(api, node), node;
}
function watcherState(watcher) {
  let state = watcherStates.get(watcher);
  if (state === undefined)
    throw TypeError(`Invalid Signal.subtle.Watcher receiver`);
  return state;
}
function observerState(observer) {
  let state = observerStates.get(observer);
  if (state === undefined)
    throw TypeError(`Invalid Aeolia observer receiver`);
  return state;
}
function markCanonicalPending(watcher, source) {
  watcherState(watcher).pending.add(source);
}
function notifyCanonicalWatcher(watcher) {
  let state = watcherState(watcher);
  if (!state.armed)
    return;
  state.armed = false;
  let previousDepth = canonicalNotificationDepth;
  canonicalNotificationDepth = previousDepth + 1;
  try {
    state.notifyCallback.call(watcher);
  } finally {
    canonicalNotificationDepth = previousDepth;
  }
}
function attachCanonicalSource(watcher, node) {
  node.canonicalWatchers.has(watcher) || (node.canonicalWatchers.add(watcher), node.watcherRefs += 1, node.live || activate(node));
}
function detachCanonicalSource(watcher, node) {
  node.canonicalWatchers.delete(watcher) && (node.watcherRefs = Math.max(0, node.watcherRefs - 1), node.live && node.watcherRefs + node.liveDependentRefs === 0 && deactivate(node));
}
function initializeWatcher(watcher, notify) {
  if (typeof notify != `function`)
    throw TypeError(`Watcher notify must be a function`);
  let state = { notifyCallback: notify, sources: /* @__PURE__ */ new Set, pending: /* @__PURE__ */ new Set, armed: true };
  watcherNodes.add(watcher), watcherStates.set(watcher, state), sourceNodesByWatcher.set(watcher, state.sources);
}
function watcherWatch(watcher, signals) {
  withLifecycleErrors(() => {
    let state = watcherState(watcher);
    if (canonicalNotificationDepth > 0 && signals.length > 0)
      throw new Fault(`watcher-write`);
    if (signals.length === 0) {
      state.armed = true;
      for (let node of state.sources)
        attachCanonicalSource(watcher, node);
      return;
    }
    let nodes = signals.map((readable) => nodeFor(readable));
    for (let node of nodes)
      state.sources.add(node), attachCanonicalSource(watcher, node);
    state.armed = true;
  });
}
function watcherUnwatch(watcher, signals) {
  withLifecycleErrors(() => {
    let state = watcherState(watcher);
    if (canonicalNotificationDepth > 0)
      throw new Fault(`watcher-write`);
    let nodes = signals.map((readable) => nodeFor(readable));
    for (let node of nodes)
      state.sources.delete(node) && (state.pending.delete(node), detachCanonicalSource(watcher, node));
  });
}
function watcherGetPending(watcher) {
  let state = watcherState(watcher);
  return [...state.pending].filter((node) => state.sources.has(node) && node.kind === `computed` && node.marked).map((node) => node.api);
}
function initializeObserver(observer, notify) {
  if (typeof notify != `function`)
    throw TypeError(`Observer notify must be a function`);
  observerStates.set(observer, { observer, notifyCallback: notify, dependencies: [], dependencyTokens: /* @__PURE__ */ new Map, pending: false, active: true, tracking: false });
}
function observerTrack(observer, run) {
  let state = observerState(observer);
  if (!state.active)
    throw new Fault(`disposed`);
  if (observerNotificationDepth > 0 || helperNotificationDepth > 0 || canonicalNotificationDepth > 0)
    throw new Fault(`watcher-read`);
  if (typeof run != `function`)
    throw TypeError(`Observer track callback must be a function`);
  if (state.tracking)
    throw new Fault(`cycle`, [`observer`]);
  let frame = { owner: state, dependencies: [], dependencySet: /* @__PURE__ */ new Set, dependencyTokens: /* @__PURE__ */ new Map }, previousTrackingSuppressed = trackingSuppressed;
  state.tracking = true, trackingStack.push(frame), trackingSuppressed = 0;
  let result, thrown, succeeded = false;
  try {
    result = run(), isPromiseLike(result) ? thrown = new Fault(`async-compute`, [`observer`]) : succeeded = true;
  } catch (error) {
    thrown = error;
  } finally {
    if (trackingStack[trackingStack.length - 1] === frame)
      trackingStack.pop();
    else {
      let frameIndex = trackingStack.indexOf(frame);
      frameIndex >= 0 && trackingStack.splice(frameIndex, 1);
    }
    trackingSuppressed = previousTrackingSuppressed, state.tracking = false;
  }
  if (state.active) {
    state.pending = false, pendingObserverNotifications.delete(state), replaceObserverDependencies(state, frame.dependencies, frame.dependencyTokens);
    for (let dependency of frame.dependencies)
      if (dependency.token !== frame.dependencyTokens.get(dependency)) {
        state.pending = true, pendingObserverNotifications.add(state);
        break;
      }
  }
  if (pendingObserverNotifications.has(state) && !propagation.inProgress && beginPropagation([]), !succeeded)
    throw thrown;
  return result;
}
function observerCheck(observer) {
  let state = observerState(observer);
  if (!state.active)
    return false;
  if (observerNotificationDepth > 0 || helperNotificationDepth > 0 || canonicalNotificationDepth > 0)
    throw new Fault(`watcher-read`);
  let changed = false;
  try {
    changed = dependenciesChanged(state.dependencies, state.dependencyTokens);
  } finally {
    state.pending = false, pendingObserverNotifications.delete(state);
  }
  return changed;
}
function observerDispose(observer) {
  let state = observerState(observer);
  if (!state.active)
    return;
  state.active = false, state.pending = false, pendingObserverNotifications.delete(state);
  let dependencies = state.dependencies;
  state.dependencies = [], state.dependencyTokens = /* @__PURE__ */ new Map;
  for (let dependency of dependencies)
    detachObserver(state, dependency);
}
function afterPropagation$1(callback) {
  if (typeof callback != `function`)
    throw TypeError(`After-propagation callback must be a function`);
  afterPropagationQueue.add(callback), propagation.inProgress || beginPropagation([]);
  let active = true;
  return () => {
    active && (active = false, afterPropagationQueue.delete(callback));
  };
}
__name(afterPropagation$1, `afterPropagation`);
function isWatcher(value) {
  return isObject(value) && watcherNodes.has(value);
}
function isState(value) {
  return isObject(value) && nodeByReadable.get(value)?.kind === `signal`;
}
function isComputed(value) {
  return isObject(value) && nodeByReadable.get(value)?.kind === `computed`;
}
function currentComputed() {
  if (trackingSuppressed > 0)
    return null;
  let owner = trackingStack[trackingStack.length - 1]?.owner;
  return owner !== undefined && `kind` in owner ? owner.api : null;
}
function untrack(run) {
  let previous = trackingSuppressed;
  trackingSuppressed += 1;
  try {
    return run();
  } finally {
    trackingSuppressed = previous;
  }
}
function withoutWrites$1(run) {
  if (typeof run != `function`)
    throw TypeError(`Read-only callback must be a function`);
  writeRefusalDepth += 1;
  try {
    return run();
  } finally {
    --writeRefusalDepth;
  }
}
__name(withoutWrites$1, `withoutWrites`);
function ensureWritesAllowed(node) {
  if (writeRefusalDepth > 0)
    throw writeForbiddenFault(node);
}
function introspectComputedSources(source) {
  let node = nodeFor(source);
  if (node.kind !== `computed`)
    throw TypeError(`Expected a Signal.Computed or Watcher`);
  return [...node.dependencies].map((item) => item.api);
}
function introspectWatcherSources(source) {
  return [...sourceNodesByWatcher.get(source) ?? []].map((item) => item.api);
}
function introspectSinks(source) {
  let node = nodeFor(source);
  return [...[...node.dependents.keys()].map((item) => item.api), ...node.canonicalWatchers];
}
function batch(run) {
  let parentDepth = propagation.batchDepth;
  propagation.batchDepth = parentDepth + 1;
  let result, failure, failed = false;
  try {
    result = run();
  } catch (error) {
    failure = error, failed = true;
  } finally {
    if (propagation.batchDepth = parentDepth, parentDepth === 0 && propagation.batchSeeds.size > 0) {
      let seeds = [...propagation.batchSeeds];
      propagation.batchSeeds.clear();
      try {
        beginPropagation(seeds);
      } catch (error) {
        failure = failed ? AggregateError([failure, error], `Aeolia batch failed`) : error, failed = true;
      }
    }
  }
  if (failed)
    throw failure;
  return result;
}
function bindReadable(readable, binding) {
  let node = nodeFor(readable);
  if (node.graphId != null && node.graphId !== binding.graphId)
    throw new Fault(`cross-graph`, [node.graphId, binding.graphId]);
  node.explicitGraphId = binding.graphId, node.graphId = binding.graphId, node.faultReporter = binding.reportFault;
}
function onLivenessChange(readable, observer) {
  let node = nodeFor(readable);
  node.livenessObservers.add(observer);
  let active = true;
  return () => {
    active && (active = false, node.livenessObservers.delete(observer));
  };
}
function onActualRead(readable, observer) {
  let node = nodeFor(readable);
  node.readObservers.add(observer);
  let active = true;
  return () => {
    active && (active = false, node.readObservers.delete(observer));
  };
}
function signalValue(source) {
  let node = nodeFor(source);
  if (node.kind !== `signal`)
    throw TypeError(`Expected a Signal.State`);
  return node.value;
}
function withPredictionReadRefusal(run) {
  let previousPredictionDepth = predictionReadRefusalDepth, previousTrackingSuppressed = trackingSuppressed;
  predictionReadRefusalDepth += 1, trackingSuppressed += 1;
  try {
    return run();
  } finally {
    trackingSuppressed = previousTrackingSuppressed, predictionReadRefusalDepth = previousPredictionDepth;
  }
}
var __internal = Object.freeze({ assertWritesAllowed: (readable) => {
  let node = nodeFor(readable);
  if (ensureWritesAllowed(node), canonicalNotificationDepth > 0 || observerNotificationDepth > 0)
    throw watcherWriteFault(node);
}, batch, bindReadable, isCurrentComputationLive: () => trackingStack.length === 0 ? undefined : trackingStack.some((frame) => (`kind` in frame.owner) && frame.owner.live), isLive: (readable) => nodeFor(readable).live, isNotifying: () => helperNotificationDepth > 0 || canonicalNotificationDepth > 0 || observerNotificationDepth > 0, isStalenessWalk: () => stalenessWalkDepth > 0, onActualRead, onLivenessChange, signalValue, withPredictionReadRefusal });
var State = class {
  [readableBrand] = true;
  constructor(initial, options = {}) {
    initializeSignalNode(this, initial, options);
  }
  get() {
    return withLifecycleErrors(() => {
      let node = nodeFor(this);
      if (node.kind !== `signal`)
        throw TypeError(`Expected a Signal.State`);
      return readNode(node, true);
    });
  }
  peek() {
    return withLifecycleErrors(() => {
      let node = nodeFor(this);
      if (node.kind !== `signal`)
        throw TypeError(`Expected a Signal.State`);
      return readNode(node, false);
    });
  }
  set(value) {
    withLifecycleErrors(() => {
      let node = nodeFor(this);
      if (node.kind !== `signal`)
        throw TypeError(`Expected a Signal.State`);
      writeNode(node, value);
    });
  }
  update(next) {
    withLifecycleErrors(() => {
      let node = nodeFor(this);
      if (node.kind !== `signal`)
        throw TypeError(`Expected a Signal.State`);
      ensureWritesAllowed(node), writeNode(node, next(node.value));
    });
  }
};
var Computed = class {
  [readableBrand] = true;
  constructor(compute, options = {}) {
    initializeComputedNode(this, compute, options);
  }
  get() {
    return withLifecycleErrors(() => {
      let node = nodeFor(this);
      if (node.kind !== `computed`)
        throw TypeError(`Expected a Signal.Computed`);
      return readNode(node, true);
    });
  }
  peek() {
    return withLifecycleErrors(() => {
      let node = nodeFor(this);
      if (node.kind !== `computed`)
        throw TypeError(`Expected a Signal.Computed`);
      return readNode(node, false);
    });
  }
};
var Watcher = class {
  constructor(notify) {
    initializeWatcher(this, notify);
  }
  watch(...signals) {
    watcherWatch(this, signals);
  }
  unwatch(...signals) {
    watcherUnwatch(this, signals);
  }
  getPending() {
    return watcherGetPending(this);
  }
};
var Observer = class {
  constructor(notify) {
    initializeObserver(this, notify);
  }
  track(run) {
    return observerTrack(this, run);
  }
  check() {
    return observerCheck(this);
  }
  dispose() {
    observerDispose(this);
  }
};
var watchedSymbol = watched;
var unwatchedSymbol = unwatched;
var Signal;
(function(_Signal) {
  _Signal.State = State, _Signal.Computed = Computed;
  let subtle;
  (function(_subtle) {
    _subtle.watched = watchedSymbol, _subtle.unwatched = unwatchedSymbol;
    function untrack$1(run) {
      return untrack(run);
    }
    __name(untrack$1, `untrack`), _subtle.untrack = untrack$1;
    function currentComputed$1() {
      return currentComputed();
    }
    __name(currentComputed$1, `currentComputed`), _subtle.currentComputed = currentComputed$1;
    function introspectSources(source) {
      return source instanceof Watcher ? introspectWatcherSources(source) : introspectComputedSources(source);
    }
    _subtle.introspectSources = introspectSources;
    function introspectSinks$1(source) {
      return introspectSinks(source);
    }
    __name(introspectSinks$1, `introspectSinks`), _subtle.introspectSinks = introspectSinks$1;
    function hasSources(source) {
      return introspectSources(source).length !== 0;
    }
    _subtle.hasSources = hasSources;
    function hasSinks(source) {
      return introspectSinks$1(source).length !== 0;
    }
    _subtle.hasSinks = hasSinks, _subtle.Watcher = Watcher;
  })(subtle ||= _Signal.subtle ||= {});
  function isState$1(value) {
    return isState(value);
  }
  __name(isState$1, `isState`), _Signal.isState = isState$1;
  function isComputed$1(value) {
    return isComputed(value);
  }
  __name(isComputed$1, `isComputed`), _Signal.isComputed = isComputed$1;
  function isWatcher$1(value) {
    return isWatcher(value);
  }
  __name(isWatcher$1, `isWatcher`), _Signal.isWatcher = isWatcher$1;
})(Signal ||= {});
function createObserver(options) {
  if (typeof options != `object` || !options)
    throw TypeError(`Observer options must be an object`);
  return new Observer(options.notify);
}
function afterPropagation(callback) {
  return afterPropagation$1(callback);
}
function withoutWrites(run) {
  return withoutWrites$1(run);
}
function signal(initial, options = {}) {
  return new State(initial, options);
}
function computed(compute, options = {}) {
  return new Computed(compute, options);
}
function subscribe(source, observer) {
  return subscribeReadable(source, observer);
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/aeolia/dist/chunks/contract-Cd55Y72H.js
var affectedBrand = Symbol(`aeolia.affected`);
var queryOptionsBrand = Symbol(`aeolia.query-options`);
function isStoreKey(value) {
  return typeof value == `string` && value.length > 0;
}
function storeKey(value) {
  if (!isStoreKey(value))
    throw TypeError(`StoreKey must be a non-empty string`);
  return value;
}
var valueOptionValidators = { abortSignal: isAbortSignal, initial: (_value) => true, equals: (value) => typeof value == `function`, snapshot: (value) => typeof value == `boolean` };
var valueOptionChecks = Object.entries(valueOptionValidators);
var valueSemanticsChecks = Object.entries({ equals: valueOptionValidators.equals, snapshot: valueOptionValidators.snapshot });
var storeOptionChecks = Object.entries({ ...valueOptionValidators, revalidateAfterMs: (value) => typeof value == `number` });
function isOptimisticMap(value) {
  if (!isObject(value))
    return false;
  let map = value;
  if (typeof map.size != `number` || !Number.isInteger(map.size) || map.size < 0 || typeof map.get != `function` || typeof map.has != `function` || typeof map.forEach != `function` || typeof map.entries != `function` || typeof map.keys != `function` || typeof map.values != `function` || typeof map[Symbol.iterator] != `function`)
    return false;
  for (let entry of value)
    if (!Array.isArray(entry) || entry.length !== 2 || !isStoreKey(entry[0]) || typeof entry[1] != `function`)
      return false;
  return true;
}
var mutationOptionChecks = Object.entries({ abortSignal: isAbortSignal, optimistic: isOptimisticMap });
function reportUnobserved(state, error) {
  if (state.onUnobservedFault !== undefined)
    try {
      state.onUnobservedFault(error);
    } catch {}
}
function graphFault(state, fault) {
  let observers = [...state.faultObservers];
  if (observers.length === 0) {
    reportUnobserved(state, fault);
    return;
  }
  for (let observer of observers)
    try {
      observer(fault);
    } catch (error) {
      reportUnobserved(state, error);
    }
}
function reportContinuationError(state, error) {
  error instanceof Fault ? graphFault(state, error) : reportUnobserved(state, error);
}
function assertGraphOpen(state) {
  if (state.disposed)
    throw new Fault(`disposed`, [String(state.graph.id)]);
}
function assertStoreOpen(runtime) {
  if (runtime.disposed || runtime.graph.__runtime.disposed)
    throw new Fault(`disposed`, [runtime.key]);
}
var runtimeByStore = /* @__PURE__ */ new WeakMap;
var graphRuntimeByGraph = /* @__PURE__ */ new WeakMap;
function registerProjection(graph, projection) {
  let state = graphRuntimeByGraph.get(graph);
  if (state === undefined)
    throw TypeError(`The value is not an Aeolia graph`);
  assertGraphOpen(state), state.projections.add(projection);
  let active = true;
  return () => {
    active && (active = false, state.projections.delete(projection));
  };
}
function reportGraphContinuationError(graph, error) {
  let state = graphRuntimeByGraph.get(graph);
  state === undefined || state.disposed || reportContinuationError(state, error);
}
function runtimeForStore(value) {
  if (value === null || typeof value != `object` && typeof value != `function`)
    return;
  let current = value;
  for (;current !== null; ) {
    let runtime = runtimeByStore.get(current);
    if (runtime !== undefined)
      return runtime;
    current = Object.getPrototypeOf(current);
  }
}
function finiteNonNegative(value, option) {
  if (!Number.isFinite(value) || value < 0)
    throw new Fault(`contract`, [option]);
  return value;
}
function isCurrentRequest(runtime) {
  for (let request of runtime.requests)
    if (!request.settled && !request.superseded && request.generation === runtime.generation && request.resetEpoch === runtime.graph.__runtime.resetEpoch)
      return request;
}
function asWindow(value, fallback) {
  let result = value ?? fallback;
  return result === undefined ? 1 / 0 : finiteNonNegative(result, `revalidateAfterMs`);
}
function statusFor(caller, at = Date.now(), landingGeneration) {
  let runtime = caller.runtime;
  return assertStoreOpen(runtime), isCurrentRequest(runtime) == null ? !runtime.hasCommitted && runtime.failing ? `failed` : runtime.hasCommitted ? runtime.failing ? `failed` : runtime.invalidated ? `stale` : landingGeneration === runtime.generation ? `ready` : runtime.invalidated || runtime.lastLandingAt != null && at - runtime.lastLandingAt >= caller.windowMs ? `stale` : `ready` : `empty` : runtime.hasCommitted ? `revalidating` : `fetching`;
}
function writeCallerStatus(caller, at = Date.now(), landingGeneration) {
  caller.statusCell.set(statusFor(caller, at, landingGeneration));
}
function writeAllStatuses(runtime, at = Date.now(), landingGeneration) {
  let errors = [];
  for (let caller of runtime.callers)
    try {
      writeCallerStatus(caller, at, landingGeneration);
    } catch (error) {
      errors.push(error);
    }
  if (errors.length === 1)
    throw errors[0];
  if (errors.length > 1)
    throw AggregateError(errors, `Several caller status writes failed`);
}
function writeElapsedStatuses(runtime, base, at) {
  let errors = [];
  for (let caller of runtime.callers)
    if (!(!Number.isFinite(caller.windowMs) || at - base < caller.windowMs))
      try {
        writeCallerStatus(caller, at);
      } catch (error) {
        errors.push(error);
      }
  if (errors.length === 1)
    throw errors[0];
  if (errors.length > 1)
    throw AggregateError(errors, `Several elapsed status writes failed`);
}
function makePending(status) {
  return computed(() => {
    let value = status.get();
    return value === `fetching` || value === `revalidating`;
  });
}
function createCaller(runtime, query, input, windowMs, abortSignal) {
  let label = `query:${query.name}:${runtime.key}:status`, statusCell = signal(`empty`, { label: `${label}:cell` }), status = computed(() => (runtime.lifecycle.get(), assertStoreOpen(runtime), statusCell.get()), { label }), caller = { query, input, windowMs, runtime, statusCell, status, pending: makePending(status), ...abortSignal === undefined ? {} : { abortSignal } }, report = (fault) => graphFault(runtime.graph.__runtime, fault);
  return __internal.bindReadable(statusCell, { graphId: runtime.graph.id, reportFault: report }), __internal.bindReadable(status, { graphId: runtime.graph.id, reportFault: report }), writeCallerStatus(caller), caller;
}
function publishStreamEvent(runtime, session, event) {
  let listeners = Array.from(session.listeners);
  for (let listener of listeners)
    if (session.listeners.has(listener))
      try {
        listener(event);
      } catch (error) {
        reportContinuationError(runtime.graph.__runtime, error);
      }
}
function collectionCandidateBefore(left, right) {
  return left.deadline < right.deadline;
}
function swapCollectionCandidates(heap, leftIndex, rightIndex) {
  let left = heap[leftIndex], right = heap[rightIndex];
  heap[leftIndex] = right, heap[rightIndex] = left, right.runtime.collectionIndex = leftIndex, left.runtime.collectionIndex = rightIndex;
}
function collectionSiftUp(state, index) {
  let heap = state.collectionHeap, current = index;
  for (;current > 0; ) {
    let parent = Math.floor((current - 1) / 2);
    if (!collectionCandidateBefore(heap[current], heap[parent]))
      break;
    swapCollectionCandidates(heap, current, parent), current = parent;
  }
  return current;
}
function collectionSiftDown(state, index) {
  let heap = state.collectionHeap, current = index;
  for (;; ) {
    let left = current * 2 + 1;
    if (left >= heap.length)
      break;
    let right = left + 1, smallest = left;
    if (right < heap.length && collectionCandidateBefore(heap[right], heap[left]) && (smallest = right), !collectionCandidateBefore(heap[smallest], heap[current]))
      break;
    swapCollectionCandidates(heap, current, smallest), current = smallest;
  }
  return current;
}
function removeCollectionCandidateAt(state, index) {
  let heap = state.collectionHeap, removed = heap[index];
  if (removed === undefined)
    return;
  let last = heap.pop();
  removed.runtime.collectionIndex = -1, last !== removed && (heap[index] = last, last.runtime.collectionIndex = index, collectionSiftDown(state, collectionSiftUp(state, index)));
}
function popCollectionCandidate(state) {
  let candidate = state.collectionHeap[0];
  if (candidate !== undefined)
    return removeCollectionCandidateAt(state, 0), candidate;
}
function isLive(runtime) {
  return runtime.liveReadableCount > 0 || runtime.readyWaiterCount > 0 || (runtime.stream?.listeners.size ?? 0) > 0;
}
function collectionCandidateEligible(runtime) {
  return !runtime.disposed && !runtime.declared && !runtime.dropped && !isLive(runtime) && runtime.requests.size === 0 && __internal.signalValue(runtime.predictionStack).length === 0;
}
function updateCollectionCandidate(runtime) {
  let state = runtime.graph.__runtime, index = runtime.collectionIndex;
  if (!collectionCandidateEligible(runtime)) {
    index >= 0 && removeCollectionCandidateAt(state, index);
    return;
  }
  let deadline = (runtime.stream?.unobservedSince ?? runtime.lastInteraction) + state.idleMs;
  if (index < 0) {
    let candidate = { runtime, deadline };
    runtime.collectionIndex = state.collectionHeap.length, state.collectionHeap.push(candidate), collectionSiftUp(state, runtime.collectionIndex);
    return;
  }
  let candidate = state.collectionHeap[index];
  if (candidate === undefined || candidate.runtime !== runtime) {
    runtime.collectionIndex = -1, updateCollectionCandidate(runtime);
    return;
  }
  candidate.deadline !== deadline && (candidate.deadline = deadline, collectionSiftDown(state, collectionSiftUp(state, index)));
}
function scheduleSweep(state) {
  state.disposed || state.sweepScheduled || (state.sweepScheduled = true, queueMicrotask(() => {
    state.sweepScheduled = false, !state.disposed && (collectExpired(state), armCollectionTimer(state));
  }));
}
function touch(runtime) {
  runtime.disposed || (runtime.lastInteraction = Date.now(), updateCollectionCandidate(runtime), scheduleSweep(runtime.graph.__runtime));
}
function interact(state) {
  assertGraphOpen(state), scheduleSweep(state);
}
function setStreamStatus(runtime, status) {
  runtime.streamStatusCell.set(status);
}
function endStream(runtime, session, status, reason) {
  if (session.ended)
    return;
  let state = runtime.graph.__runtime, current = runtime.stream === session && session.resetEpoch === state.resetEpoch;
  session.ended = true, current && publishStreamEvent(runtime, session, { kind: `close`, failed: status === `failed`, reason }), session.listeners.clear(), runtime.stream === session && (runtime.stream = undefined), state.activeControllers.delete(session.controller), session.controller.abort();
  let iterator = session.iterator;
  if (iterator != null && typeof iterator.return == `function`)
    try {
      Promise.resolve(iterator.return()).catch(() => {
        return;
      });
    } catch {}
  if (current && state.resetEpoch === session.resetEpoch) {
    try {
      __internal.batch(() => {
        state.resetEpoch === session.resetEpoch && (status === `failed` ? (runtime.failing = true, runtime.invalidated = true, runtime.errorCell.set(reason), writeAllStatuses(runtime)) : status === `empty` && (runtime.failing = false, runtime.invalidated = false, runtime.errorCell.set(undefined)), setStreamStatus(runtime, status));
      });
    } catch (error) {
      state.resetEpoch === session.resetEpoch && reportContinuationError(state, error);
    }
    state.resetEpoch === session.resetEpoch && scheduleSweep(runtime.graph.__runtime);
  }
}
function dropStore(runtime) {
  runtime.disposed || runtime.declared || runtime.dropped || isLive(runtime) || runtime.requests.size > 0 || runtime.predictionStack.peek().length > 0 || (runtime.stream != null && endStream(runtime, runtime.stream, `empty`), runtime.timer != null && (clearTimeout(runtime.timer), runtime.timer = undefined), runtime.source = undefined, runtime.streamSource = undefined, runtime.onReadableActivation = undefined, runtime.refreshOnActivation = false, runtime.hasCommitted = false, runtime.failing = false, runtime.recoveryDisarmed = false, runtime.invalidated = false, runtime.lastLandingAt = undefined, runtime.lastSettledAt = undefined, runtime.errorCell.set(undefined), runtime.presence.set(false), runtime.committed.set(undefined), runtime.predictionStack.set([]), runtime.streamStatusCell.set(`empty`), writeAllStatuses(runtime), runtime.callers.length = 0, runtime.dropped = true, runtime.lastInteraction = Date.now(), updateCollectionCandidate(runtime));
}
function collectExpired(state) {
  if (state.disposed)
    return;
  let at = Date.now();
  for (;state.collectionHeap[0] != null && state.collectionHeap[0].deadline <= at; )
    dropStore(popCollectionCandidate(state).runtime);
}
function armCollectionTimer(state) {
  if (state.disposed)
    return;
  let due = state.collectionHeap[0]?.deadline;
  if (state.collectionTimer != null && clearTimeout(state.collectionTimer), due === undefined) {
    state.collectionTimer = undefined;
    return;
  }
  let delay = Math.max(0, due - Date.now());
  state.collectionTimer = setTimeout(() => {
    state.collectionTimer = undefined, !state.disposed && (collectExpired(state), armCollectionTimer(state));
  }, Math.min(2147483647, delay));
}
var storeSubscribe = Symbol(`aeolia.store-subscribe`);
function storeSubscribeOf(source) {
  if (!isObject(source))
    return;
  let candidate = source[storeSubscribe];
  return typeof candidate == `function` ? candidate : undefined;
}
function subscribe2(source, observer) {
  if (typeof observer != `function`)
    throw TypeError(`Subscription observer must be a function`);
  let storeSubscription = storeSubscribeOf(source);
  return storeSubscription === undefined ? typeof source == `object` && source && `value` in source ? subscribe(source.value, observer) : subscribe(source, observer) : storeSubscription(observer);
}
function issue(runtime) {
  return runtime.generation += 1, runtime.generation;
}
function recordLanding(runtime, value, landingGeneration) {
  assertStoreOpen(runtime), runtime.lastLandingAt = Date.now(), runtime.failing = false, runtime.invalidated = false, runtime.refreshOnActivation = false, runtime.dropped = false;
  let errors = [];
  try {
    runtime.errorCell.set(undefined);
  } catch (error) {
    errors.push(error);
  }
  try {
    runtime.committed.set(value);
  } catch (error) {
    errors.push(error);
  }
  runtime.hasCommitted = true;
  try {
    runtime.presence.set(true);
  } catch (error) {
    errors.push(error);
  }
  touch(runtime);
  try {
    writeAllStatuses(runtime, Date.now(), landingGeneration);
  } catch (error) {
    errors.push(error);
  }
  if (errors.length === 1)
    throw errors[0];
  if (errors.length > 1)
    throw AggregateError(errors, `Store landing propagation failed`);
}
function configureDeclaredStore(runtime, definition) {
  runtime.configured || (runtime.configured = true, runtime.declared = true, runtime.initial = definition.initial, runtime.initialSpecified = true, runtime.equals = definition.equals ?? Object.is, runtime.equalsSpecified = definition.equals != null, runtime.snapshot = definition.snapshot ?? false, runtime.snapshotSpecified = definition.snapshot != null, runtime.hasCommitted || (runtime.hasCommitted = true, runtime.lastLandingAt = Date.now(), runtime.committed.set(definition.initial), runtime.presence.set(true)), touch(runtime));
}
function retirePredictions(runtime, ids) {
  if (ids.length === 0)
    return;
  let covered = new Set(ids), current = runtime.predictionStack.peek(), next = current.filter((prediction) => !(prediction.succeeded && covered.has(prediction.id)));
  next.length !== current.length && (runtime.predictionStack.set(next), updateCollectionCandidate(runtime), scheduleSweep(runtime.graph.__runtime));
}
function finishRequest(runtime, request) {
  if (request.settled)
    return false;
  request.settled = true, request.removeCallerAbort(), request.removeRequestAbort?.(), request.removeRequestAbort = undefined, runtime.graph.__runtime.activeControllers.delete(request.controller), runtime.requests.delete(request), updateCollectionCandidate(runtime);
  let current = !request.superseded && request.generation === runtime.generation && request.resetEpoch === runtime.graph.__runtime.resetEpoch;
  return current && (runtime.lastSettledAt = Date.now()), current;
}
function reportRequestOutcome(request, outcome) {
  request.outcomeReported || (request.outcomeReported = true, request.resolveOutcome(outcome));
}
function settleQuerySuccess(runtime, request, value) {
  reportRequestOutcome(request, { ok: true });
  let state = runtime.graph.__runtime, current = finishRequest(runtime, request), wasActive = runtime.activeRequest === request;
  if (wasActive && (runtime.activeRequest = undefined), !current || runtime.disposed || !wasActive) {
    scheduleSweep(runtime.graph.__runtime);
    return;
  }
  runtime.recoveryDisarmed = false;
  try {
    __internal.batch(() => {
      retirePredictions(runtime, request.predictionIds), recordLanding(runtime, value, request.generation);
    });
  } catch (error) {
    !runtime.disposed && request.resetEpoch === state.resetEpoch && reportContinuationError(state, error);
  }
  if (!runtime.disposed && request.resetEpoch === state.resetEpoch)
    try {
      armStoreTimer(runtime);
    } catch (error) {
      !runtime.disposed && request.resetEpoch === state.resetEpoch && reportContinuationError(state, error);
    }
}
function settleQueryFailure(runtime, request, reason) {
  reportRequestOutcome(request, { ok: false, error: reason });
  let state = runtime.graph.__runtime, current = finishRequest(runtime, request), wasActive = runtime.activeRequest === request;
  if (wasActive && (runtime.activeRequest = undefined), !current || runtime.disposed || !wasActive) {
    scheduleSweep(runtime.graph.__runtime);
    return;
  }
  runtime.recoveryDisarmed = request.automaticRecovery;
  try {
    __internal.batch(() => {
      runtime.failing = true, runtime.invalidated = true, runtime.errorCell.set(reason), touch(runtime), writeAllStatuses(runtime);
    });
  } catch (error) {
    !runtime.disposed && request.resetEpoch === state.resetEpoch && reportContinuationError(state, error);
  }
  if (!(runtime.disposed || request.resetEpoch !== state.resetEpoch) && (request.automaticRecovery && reportContinuationError(state, new Fault(`contract`, [runtime.key, `automatic query recovery exhausted`])), !runtime.disposed && request.resetEpoch === state.resetEpoch))
    try {
      armStoreTimer(runtime);
    } catch (error) {
      !runtime.disposed && request.resetEpoch === state.resetEpoch && reportContinuationError(state, error);
    }
}
function startQuery(runtime, caller, force, abortSignal, automaticRecovery = false) {
  return startQueryRequest(runtime, caller, force, abortSignal, automaticRecovery)?.promise ?? Promise.resolve();
}
function startQueryRequest(runtime, caller, force, abortSignal, automaticRecovery = false) {
  assertStoreOpen(runtime), __internal.assertWritesAllowed(runtime.committed);
  let state = runtime.graph.__runtime, resetEpoch = state.resetEpoch;
  if (interact(state), !force) {
    let existing = isCurrentRequest(runtime);
    if (existing != null)
      return runtime.refreshOnActivation = false, existing;
  }
  if (!force && runtime.recoveryDisarmed || (runtime.refreshOnActivation = false, force && (runtime.recoveryDisarmed = false), runtime.activeRequest != null && !runtime.activeRequest.settled && (runtime.activeRequest.superseded = true, runtime.activeRequest.controller.abort(), state.resetEpoch !== resetEpoch || state.disposed)))
    return;
  runtime.timer != null && (clearTimeout(runtime.timer), runtime.timer = undefined);
  let controller = new AbortController, removeCallerAbort = addSignalAbort(abortSignal, controller), generation = issue(runtime), source = { query: caller.query, input: caller.input }, resolveOutcome, outcome = new Promise((resolve) => {
    resolveOutcome = resolve;
  }), request = { controller, generation, resetEpoch, automaticRecovery, predictionIds: __internal.signalValue(runtime.predictionStack).filter((prediction) => prediction.succeeded && !prediction.dead).map((prediction) => prediction.id), promise: Promise.resolve(), outcome, resolveOutcome, outcomeReported: false, removeCallerAbort, settled: false, superseded: false };
  runtime.source = source, runtime.requests.add(request), updateCollectionCandidate(runtime);
  let predecessor = runtime.activeRequest;
  state.resetOperation?.epoch === resetEpoch && predecessor !== undefined && !predecessor.settled && !predecessor.outcomeReported && predecessor.resetEpoch === resetEpoch && (predecessor.outcomeReported = true, outcome.then((result) => predecessor.resolveOutcome(result))), runtime.activeRequest = request, state.activeControllers.add(controller);
  let setupError, setupFailed = false;
  try {
    __internal.batch(() => {
      runtime.failing = false, runtime.errorCell.set(undefined), touch(runtime), writeAllStatuses(runtime);
    });
  } catch (error) {
    setupError = error, setupFailed = true;
  }
  if (state.resetEpoch !== resetEpoch || state.disposed)
    return setupFailed && reportContinuationError(state, setupError), request;
  let onRequestAbort = () => {
    !request.superseded && !request.settled && runtime.activeRequest === request && request.generation === runtime.generation && request.resetEpoch === state.resetEpoch && !runtime.disposed && settleQueryFailure(runtime, request, controller.signal.reason);
  };
  if (controller.signal.addEventListener(`abort`, onRequestAbort, { once: true }), request.removeRequestAbort = () => controller.signal.removeEventListener(`abort`, onRequestAbort), controller.signal.aborted && onRequestAbort(), request.resetEpoch !== state.resetEpoch || runtime.disposed)
    return request;
  let result;
  try {
    let options = { abortSignal: controller.signal, graph: state.graph.id, key: runtime.key };
    result = Promise.resolve(caller.query.fetch(caller.input, options));
  } catch (error) {
    result = Promise.reject(error);
  }
  if (request.promise = result.then((value) => {
    settleQuerySuccess(runtime, request, value);
  }, (error) => {
    settleQueryFailure(runtime, request, error);
  }), setupFailed)
    throw setupError;
  return request;
}
function callerForSource(runtime, source) {
  let existing = runtime.callers.find((entry) => entry.query === source.query && Object.is(entry.input, source.input));
  if (existing != null)
    return existing;
  let caller = createCaller(runtime, source.query, source.input, asWindow(undefined, source.query.revalidateAfterMs));
  return runtime.callers.push(caller), caller;
}
function armStoreTimer(runtime) {
  if (assertStoreOpen(runtime), runtime.timer != null && (clearTimeout(runtime.timer), runtime.timer = undefined), runtime.recoveryDisarmed || runtime.dropped || isCurrentRequest(runtime) != null)
    return;
  let base = Math.max(runtime.lastLandingAt ?? 0, runtime.lastSettledAt ?? 0);
  if (base === 0 && runtime.lastLandingAt === undefined && runtime.lastSettledAt === undefined)
    return;
  let at = Date.now(), deadline = runtime.invalidated && !runtime.failing && runtime.valueLive ? at : undefined;
  for (let caller of runtime.callers) {
    if (!Number.isFinite(caller.windowMs))
      continue;
    let candidate = base + caller.windowMs;
    if (candidate <= at) {
      (runtime.valueLive || caller.statusCell.peek() === `ready`) && (deadline = at);
      continue;
    }
    (deadline === undefined || candidate < deadline) && (deadline = candidate);
  }
  if (deadline === undefined)
    return;
  let delay = Math.min(2147483647, Math.max(0, deadline - at));
  runtime.timer = setTimeout(() => {
    if (runtime.timer = undefined, runtime.disposed || runtime.dropped)
      return;
    let firedAt = Date.now();
    if (firedAt < deadline) {
      armStoreTimer(runtime);
      return;
    }
    try {
      writeElapsedStatuses(runtime, base, firedAt);
    } catch (error) {
      reportContinuationError(runtime.graph.__runtime, error);
    }
    if (runtime.valueLive && runtime.source != null) {
      let source = runtime.source, caller = callerForSource(runtime, source), recovering = runtime.failing;
      try {
        startQuery(runtime, caller, false, undefined, recovering);
      } catch (error) {
        reportContinuationError(runtime.graph.__runtime, error);
      }
      return;
    }
    armStoreTimer(runtime);
  }, delay);
}
var STORE_ABSENT = Symbol(`aeolia.store-absent`);
function storeEquals(runtime, a, b) {
  if (a === undefined && b === undefined)
    return true;
  if (a === undefined || b === undefined)
    return false;
  try {
    return runtime.equals(a, b);
  } catch {
    return graphFault(runtime.graph.__runtime, new Fault(`equals`, [runtime.key])), false;
  }
}
function observeStoreReadable(runtime, readable, observation = {}) {
  let state = runtime.graph.__runtime;
  runtime.readStops.push(__internal.onActualRead(readable, () => {
    assertStoreOpen(runtime), touch(runtime);
  })), runtime.livenessStops.push(__internal.onLivenessChange(readable, (live) => {
    runtime.liveReadableCount += live ? 1 : -1, runtime.liveReadableCount < 0 && (runtime.liveReadableCount = 0), observation.isValue === true && (runtime.valueLive = live), runtime.stream !== undefined && (live ? runtime.stream.unobservedSince = undefined : isLive(runtime) || (runtime.stream.unobservedSince = Date.now())), live && (touch(runtime), runtime.onReadableActivation?.(), observation.armsFreshness === true && armStoreTimer(runtime)), updateCollectionCandidate(runtime), scheduleSweep(state);
  }));
}
function subscribeStore(runtime, observer) {
  assertStoreOpen(runtime);
  let presentValue = computed(() => runtime.presence.get() ? runtime.value.get() : STORE_ABSENT, { equals: () => false, label: `store:${String(runtime.key)}:subscription-value` });
  return subscribe(presentValue, (value) => {
    value !== STORE_ABSENT && observer(value);
  });
}
function directWrite(runtime, value) {
  assertStoreOpen(runtime), __internal.assertWritesAllowed(runtime.committed), interact(runtime.graph.__runtime), issue(runtime);
  try {
    recordLanding(runtime, value);
  } finally {
    armStoreTimer(runtime);
  }
}
function makeStore(state, key, definition) {
  let runtime, committed = signal(definition?.initial, { label: `store:${String(key)}:committed`, equals: (a, b) => storeEquals(runtime, a, b) }), predictionStack = signal([], { label: `store:${String(key)}:predictions` }), presence = signal(definition != null, { label: `store:${String(key)}:presence` }), lifecycle = signal(0, { label: `store:${String(key)}:lifecycle` }), errorCell = signal(undefined, { label: `store:${String(key)}:error` }), streamStatusCell = signal(`empty`, { label: `store:${String(key)}:stream-status` }), error = computed(() => (runtime.lifecycle.get(), assertStoreOpen(runtime), errorCell.get()), { label: `store:${String(key)}:error-read` }), streamStatus = computed(() => (runtime.lifecycle.get(), assertStoreOpen(runtime), streamStatusCell.get()), { label: `store:${String(key)}:stream-status-read` }), folded = computed(() => {
    runtime.lifecycle.get(), assertStoreOpen(runtime);
    let committedValue = committed.get(), predictions = predictionStack.get(), result = committedValue;
    for (let prediction of predictions)
      result = prediction.apply(result);
    return result;
  }, { equals: (a, b) => storeEquals(runtime, a, b), label: `store:${String(key)}` }), store = { key, graph: state.graph.id, value: folded, set(value) {
    directWrite(runtime, value);
  }, update(next) {
    assertStoreOpen(runtime), __internal.assertWritesAllowed(runtime.committed), interact(state), directWrite(runtime, next(__internal.signalValue(runtime.committed)));
  } };
  Object.defineProperty(store, storeSubscribe, { configurable: false, enumerable: false, value: (observer) => subscribeStore(runtime, observer) }), runtime = { graph: state.graph, key, store, committed, predictionStack, presence, value: folded, lifecycle, error, errorCell, streamStatusCell, streamStatus, callers: [], requests: /* @__PURE__ */ new Set, livenessStops: [], readStops: [], ...definition?.initial === undefined ? {} : { initial: definition.initial }, equals: definition?.equals ?? Object.is, snapshot: definition?.snapshot ?? false, configured: definition != null, declared: definition != null, initialSpecified: definition != null, equalsSpecified: definition?.equals != null, snapshotSpecified: definition?.snapshot != null, hasCommitted: definition != null, failing: false, recoveryDisarmed: false, invalidated: false, ...definition === undefined ? {} : { lastLandingAt: Date.now() }, refreshOnActivation: false, generation: 0, lastInteraction: Date.now(), collectionIndex: -1, liveReadableCount: 0, readyWaiterCount: 0, valueLive: false, dropped: false, disposed: false };
  let report = (fault) => graphFault(state, fault);
  for (let readable of [committed, predictionStack, presence, folded, lifecycle, errorCell, error, streamStatusCell, streamStatus])
    __internal.bindReadable(readable, { graphId: state.graph.id, reportFault: report });
  return observeStoreReadable(runtime, folded, { isValue: true, armsFreshness: true }), observeStoreReadable(runtime, presence), observeStoreReadable(runtime, error, { armsFreshness: true }), runtimeByStore.set(store, runtime), definition != null && touch(runtime), runtime;
}
function getOrCreateStore(state, key, definition) {
  interact(state);
  let existing = state.stores.get(String(key));
  if (existing != null)
    return definition != null && configureDeclaredStore(existing, definition), touch(existing), existing;
  let runtime = makeStore(state, key, definition);
  return state.stores.set(String(key), runtime), runtime;
}
function realmStores(graph) {
  let state = graph.__runtime;
  return assertGraphOpen(state), [...state.stores.values()].map((runtime) => ({ key: runtime.key, snapshot: runtime.snapshot, hasCommitted: runtime.hasCommitted, generation: runtime.generation, ...runtime.lastLandingAt === undefined ? {} : { lastLandingAt: runtime.lastLandingAt }, committedValue: () => __internal.signalValue(runtime.committed) }));
}
function realmNamespace(graph) {
  let state = graph.__runtime;
  return assertGraphOpen(state), state.namespace;
}
function adoptRealmEntry(graph, key, value, foreignGeneration, landingAt) {
  let state = graph.__runtime;
  assertGraphOpen(state);
  let definition = state.declaredStores.get(key), runtime = getOrCreateStore(state, storeKey(key), definition);
  runtime.generation = Math.max(runtime.generation, foreignGeneration), issue(runtime), runtime.lastLandingAt = landingAt, runtime.failing = false, runtime.invalidated = false, runtime.errorCell.set(undefined), runtime.committed.set(value), runtime.hasCommitted = true, runtime.presence.set(true), runtime.dropped = false, touch(runtime), writeAllStatuses(runtime), armStoreTimer(runtime);
}
var __internal2 = Object.freeze({ runtimeOf(store) {
  let runtime = runtimeForStore(store);
  if (runtime !== undefined)
    return runtime;
  throw TypeError(`The value is not an Aeolia graph store`);
}, issueGeneration: issue, collectExpired, touch, registerProjection, reportContinuationError: reportGraphContinuationError, realmStores, realmNamespace, adoptRealmEntry });
var terminalProjectionReadableFinalizer = new FinalizationRegistry((cleanup) => {
  if (--cleanup.remainingReadables, cleanup.remainingReadables === 0) {
    let state = cleanup.state.deref(), projection = cleanup.projection.deref();
    state !== undefined && projection !== undefined && state.projections.delete(projection);
  }
});

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/owner.js
var bodyDepth = 0;
var cleanupDepth = 0;
var nativePromiseConstructor = Promise;
var nativePromiseThen = Promise.prototype.then;
var nativeReflectApply = Reflect.apply;
var renderOwners = [];
function runComponentBody(run) {
  bodyDepth++;
  try {
    return run();
  } finally {
    bodyDepth--;
  }
}
function runRenderContext(owner, run) {
  owner.assertActive();
  renderOwners.push({ owner, scheduled: false });
  try {
    return run();
  } finally {
    renderOwners.pop();
  }
}
function runScheduledRenderContext(owner, run) {
  owner.assertActive();
  renderOwners.push({ owner, scheduled: true });
  try {
    return run();
  } finally {
    renderOwners.pop();
  }
}
function isScheduledRender(owner) {
  const current = renderOwners[renderOwners.length - 1];
  return current?.owner === owner && current.scheduled;
}

class RenderFault extends Error {
  kind;
  constructor(kind, message) {
    super(message);
    this.name = "RenderFault";
    this.kind = kind;
  }
}

class ResetRenderSuspension extends Error {
  constructor() {
    super("A query source is unavailable while its reset recovery is pending");
    this.name = "ResetRenderSuspension";
  }
}
var closeOwnerAdmission = Symbol("Owner.closeAdmission");

class CleanupObservationFault extends Error {
  kind = "cleanup-observation";
  incomplete = true;
  cause;
  constructor(cause) {
    super("Cleanup observation failed; retirement is incomplete");
    this.name = "CleanupObservationFault";
    this.cause = cause;
  }
}

class CleanupRetirementCycleFault extends Error {
  kind = "cleanup-retirement-cycle";
  incomplete = true;
  constructor() {
    super("Cleanup cannot wait for its own retirement operation");
    this.name = "CleanupRetirementCycleFault";
  }
}
var ownerRetirementOperations = new WeakMap;
var ownerRetirementByPromise = new WeakMap;
var ownerRetirementByOwner = new WeakMap;
var ownerRetirementAliasesByOwner = new WeakMap;
var actualOwnerInstances = new WeakSet;
function bindOwnerRetirementAliases(owner, operation) {
  ownerRetirementByOwner.set(owner, operation);
  const aliases = ownerRetirementAliasesByOwner.get(owner);
  if (!aliases)
    return;
  for (const alias of aliases)
    ownerRetirementByPromise.set(alias, operation);
  ownerRetirementAliasesByOwner.delete(owner);
}
function observeSyncRetirementPromise(operation) {
  nativeReflectApply(nativePromiseThen, operation.promise, [undefined, () => {
    return;
  }]);
}
function cleanupFailureAggregate(failures, message) {
  const reasons = failures.filter((failure) => failure.state === "rejected").flatMap((failure) => failure.causes ?? [failure.reason]);
  return reasons.length ? new AggregateError(reasons, message) : undefined;
}
function reportRetirementFailures(operation, failures) {
  const aggregate = cleanupFailureAggregate(failures, "Component cleanup failed");
  if (!aggregate)
    return { threw: false };
  try {
    reportFault(operation.initiator, aggregate);
    return { threw: false };
  } catch (reason) {
    return { threw: true, reason };
  }
}
function finishOwnerRetirement(operation) {
  if (operation.settled || !operation.teardownFinished || operation.pending !== 0)
    return;
  operation.settled = true;
  const aggregate = cleanupFailureAggregate(operation.failures, "Component cleanup failed");
  const active = ownerRetirementOperations.get(operation.initiator.context);
  active?.delete(operation);
  if (active?.size === 0)
    ownerRetirementOperations.delete(operation.initiator.context);
  operation.dependencies.clear();
  operation.dependencySlots.clear();
  if (aggregate)
    operation.reject(aggregate);
  else
    operation.resolve();
  if (operation.mode !== "sync" || operation.asynchronousReported)
    return;
  const asynchronousFailures = operation.failures.filter((failure) => failure.asynchronous && failure.reportable !== false);
  if (asynchronousFailures.length) {
    operation.asynchronousReported = true;
    reportRetirementFailures(operation, asynchronousFailures);
  }
}
function retirementDependsOn(operation, target, visited = new Set) {
  if (operation === target)
    return true;
  if (visited.has(operation))
    return false;
  visited.add(operation);
  for (const dependency of operation.dependencies)
    if (retirementDependsOn(dependency, target, visited))
      return true;
  return false;
}
function ownerAncestorDistance(ancestor, descendant) {
  let distance = 0;
  for (let current = descendant;current; current = current.parent) {
    if (current === ancestor)
      return distance;
    distance++;
  }
  return;
}
function storeSynchronousIncompleteFailure(operation, slot, reason) {
  let synchronousIndex = 0;
  for (const current of operation.failures) {
    if (current === slot)
      break;
    if (!current.asynchronous && current.state === "rejected")
      synchronousIndex++;
  }
  slot.asynchronous = false;
  slot.incomplete = true;
  slot.state = "rejected";
  slot.reason = reason;
  operation.synchronousFailures.splice(synchronousIndex, 0, reason);
  operation.incomplete = true;
}
function dependOnOwnerRetirement(operation, dependency, dependencySlot) {
  if (operation.settled || operation.dependencies.has(dependency))
    return;
  const slot = dependencySlot ?? {
    asynchronous: false,
    incomplete: false,
    state: "pending"
  };
  if (!dependencySlot)
    operation.failures.push(slot);
  if (operation === dependency || retirementDependsOn(dependency, operation)) {
    storeSynchronousIncompleteFailure(operation, slot, new CleanupRetirementCycleFault);
    return;
  }
  slot.asynchronous = true;
  slot.incomplete = dependency.incomplete;
  slot.reportable = dependency.mode !== "sync";
  operation.incomplete ||= dependency.incomplete;
  operation.dependencies.add(dependency);
  operation.dependencySlots.set(dependency, slot);
  operation.pending++;
  try {
    nativeReflectApply(nativePromiseThen, dependency.promise, [
      () => {
        slot.state = "fulfilled";
        operation.pending--;
        finishOwnerRetirement(operation);
      },
      (reason) => {
        slot.state = "rejected";
        slot.reason = reason;
        slot.incomplete = dependency.incomplete;
        slot.causes = reason instanceof AggregateError && reason.message === "Component cleanup failed" ? [...reason.errors] : [reason];
        operation.incomplete ||= dependency.incomplete;
        operation.pending--;
        finishOwnerRetirement(operation);
      }
    ]);
  } catch (reason) {
    operation.pending--;
    storeSynchronousIncompleteFailure(operation, slot, new CleanupObservationFault(reason));
  }
}
function registerOwnerRetirement(operation) {
  const active = ownerRetirementOperations.get(operation.initiator.context) ?? new Set;
  const pending = [...active].filter((candidate) => !candidate.settled);
  const ancestors = pending.map((candidate) => ({
    operation: candidate,
    distance: ownerAncestorDistance(candidate.initiator, operation.initiator)
  })).filter((candidate) => candidate.distance !== undefined).sort((left, right) => left.distance - right.distance);
  active.add(operation);
  ownerRetirementOperations.set(operation.initiator.context, active);
  if (ancestors.length) {
    dependOnOwnerRetirement(ancestors[0].operation, operation);
    return;
  }
  for (const candidate of pending) {
    if (ownerAncestorDistance(operation.initiator, candidate.initiator) === undefined)
      continue;
    const hasIntermediateOperation = pending.some((intermediate) => intermediate !== candidate && ownerAncestorDistance(operation.initiator, intermediate.initiator) !== undefined && ownerAncestorDistance(intermediate.initiator, candidate.initiator) !== undefined);
    if (!hasIntermediateOperation)
      dependOnOwnerRetirement(operation, candidate);
  }
}
function makeOwnerRetirementOperation(initiator, mode, reportSynchronous) {
  let resolve;
  let reject;
  const promise = new nativePromiseConstructor((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  const operation = {
    initiator,
    mode,
    reportSynchronous,
    failures: [],
    synchronousFailures: [],
    promise,
    dependencies: new Set,
    dependencySlots: new Map,
    resolve,
    reject,
    pending: 0,
    teardownFinished: false,
    incomplete: false,
    settled: false,
    synchronousReported: false,
    asynchronousReported: false
  };
  ownerRetirementByPromise.set(promise, operation);
  return operation;
}
function recordCleanupFailure(operation, reason) {
  const slot = {
    asynchronous: false,
    incomplete: false,
    state: "rejected",
    reason
  };
  operation.failures.push(slot);
  operation.synchronousFailures.push(reason);
}
function recordCleanupFailureAtSlot(operation, slot, reason) {
  let synchronousIndex = 0;
  for (const current of operation.failures) {
    if (current === slot)
      break;
    if (!current.asynchronous && current.state === "rejected")
      synchronousIndex++;
  }
  slot.asynchronous = false;
  slot.state = "rejected";
  slot.reason = reason;
  operation.synchronousFailures.splice(synchronousIndex, 0, reason);
}
function storeCleanupObservationFault(operation, slot, reason) {
  storeSynchronousIncompleteFailure(operation, slot, new CleanupObservationFault(reason));
}
function observeCleanupReturn(operation, slot, value) {
  if ((typeof value !== "object" || value === null) && typeof value !== "function") {
    slot.state = "fulfilled";
    return;
  }
  const dependency = ownerRetirementByPromise.get(value);
  if (dependency) {
    const dependencySlot = operation.dependencySlots.get(dependency);
    if (dependencySlot) {
      dependencySlot.asynchronous = true;
      dependencySlot.incomplete = dependency.incomplete;
      dependencySlot.reportable = dependency.mode !== "sync";
      operation.incomplete ||= dependency.incomplete;
      const callbackIndex = operation.failures.indexOf(slot);
      const dependencyIndex = operation.failures.indexOf(dependencySlot);
      if (callbackIndex >= 0 && dependencyIndex >= 0 && callbackIndex < dependencyIndex) {
        operation.failures.splice(dependencyIndex, 1);
        operation.failures.splice(callbackIndex, 1, dependencySlot);
      } else if (callbackIndex >= 0) {
        operation.failures.splice(callbackIndex, 1);
      }
      return;
    }
    dependOnOwnerRetirement(operation, dependency, slot);
    return;
  }
  slot.asynchronous = true;
  operation.pending++;
  try {
    nativeReflectApply(nativePromiseThen, value, [
      () => {
        slot.state = "fulfilled";
        operation.pending--;
        finishOwnerRetirement(operation);
      },
      (reason) => {
        slot.state = "rejected";
        slot.reason = reason;
        operation.pending--;
        finishOwnerRetirement(operation);
      }
    ]);
  } catch (reason) {
    operation.pending--;
    storeCleanupObservationFault(operation, slot, reason);
  }
}
var resourceLifecycles = new WeakMap;

class Owner {
  context;
  parentOwner;
  identity;
  generation;
  children = [];
  nodes = new Set;
  publicationChecks = new Set;
  state = "building";
  executingBody = true;
  errorHandler;
  asyncBoundary;
  commitDeferred = false;
  deferStructural = false;
  controller = new AbortController;
  cleanups = [];
  releases = [];
  commits = [];
  styleLifecycle;
  constructor(context, parent, identity) {
    this.context = context;
    this.parentOwner = parent;
    this.identity = identity;
    this.generation = context.nextGeneration++;
    this.asyncBoundary = parent?.asyncBoundary;
    parent?.assertActive();
    parent?.children.push(this);
    actualOwnerInstances.add(this);
  }
  get parent() {
    return this.parentOwner;
  }
  reparent(parent) {
    if (this.state !== "suspended")
      throw new RenderFault("owner-state", "Only suspended owners can be reparented");
    parent.assertActive();
    if (parent.state !== "mounted")
      throw new RenderFault("owner-state", "A retained owner requires a mounted parent");
    if (parent.context !== this.context)
      throw new RenderFault("owner-parent", "Owners from different runtimes cannot be reparented");
    for (let current = parent;current; current = current.parent) {
      if (current === this)
        throw new RenderFault("owner-parent", "An owner cannot be reparented beneath its subtree");
    }
    if (this.parentOwner === parent)
      return;
    if (this.parentOwner) {
      const index = this.parentOwner.children.indexOf(this);
      if (index >= 0)
        this.parentOwner.children.splice(index, 1);
    }
    this.parentOwner = parent;
    parent.children.push(this);
  }
  get signal() {
    return this.controller.signal;
  }
  assertActive() {
    if (this.state === "cleaning" || this.state === "destroyed") {
      throw new RenderFault("disposed", `Component ${this.identity} is no longer active`);
    }
  }
  assertReadable() {
    if (this.state === "destroyed") {
      throw new RenderFault("disposed", `Component ${this.identity} was destroyed`);
    }
  }
  isCommitted() {
    if (this.state !== "mounted" || this.commitDeferred)
      return false;
    let current = this.parent;
    while (current) {
      if (current.state !== "mounted" || current.commitDeferred)
        return false;
      current = current.parent;
    }
    return true;
  }
  suspend() {
    if (this.state !== "mounted")
      return;
    this.context.scheduler.suspend(this);
  }
  resume() {
    if (this.state !== "suspended")
      return;
    this.context.scheduler.resume(this);
  }
  onCleanup(cleanup) {
    this.assertActive();
    this.cleanups.push(cleanup);
  }
  onRelease(release) {
    this.assertActive();
    this.releases.push(release);
  }
  onCommit(run) {
    this.assertActive();
    if (this.state === "mounted")
      run();
    else
      this.commits.push(run);
  }
  bindStyleLifecycle(lifecycle, ownerId) {
    this.assertActive();
    if (this.state !== "building")
      throw new RenderFault("style-owner-state", "Styles must bind while an Owner is building");
    const existing = this.styleLifecycle;
    if (existing) {
      if (existing.lifecycle === lifecycle && existing.ownerId === ownerId)
        return;
      throw new RenderFault("style-owner-binding", "An Owner cannot bind multiple style definitions");
    }
    this.styleLifecycle = { lifecycle, ownerId };
  }
  suspendStyles() {
    const binding = this.styleLifecycle;
    if (binding)
      binding.lifecycle.suspended(this, binding.ownerId);
  }
  resumeStyles() {
    const binding = this.styleLifecycle;
    if (binding)
      binding.lifecycle.resumed(this, binding.ownerId);
  }
  commit() {
    this.assertActive();
    if (this.commitDeferred)
      return;
    if (this.state === "mounted") {
      for (const child of this.children) {
        if (child.state === "building" || child.state === "mounted")
          child.commit();
      }
      return;
    }
    this.executingBody = false;
    this.state = "mounted";
    if (this.styleLifecycle) {
      this.styleLifecycle.lifecycle.committed(this, this.styleLifecycle.ownerId);
    }
    for (const child of this.children)
      child.commit();
    for (const run of this.commits.splice(0)) {
      if (this.signal.aborted)
        return;
      run();
    }
  }
  dispose(reason = new RenderFault("cancelled", "Component removed")) {
    return this.startRetirement("join", reason, false).promise;
  }
  disposeSync(reason = new RenderFault("cancelled", "Component removed")) {
    this.startRetirement("sync", reason, true);
  }
  [closeOwnerAdmission](mode, reason = new RenderFault("cancelled", "Component removed"), closeAdmission) {
    return this.startRetirement(mode, reason, mode === "sync", closeAdmission).promise;
  }
  startRetirement(mode, reason, reportSynchronous, closeAdmission) {
    const existing = ownerRetirementByOwner.get(this);
    if (existing) {
      return existing;
    }
    for (let parent = this.parent;parent; parent = parent.parent) {
      const ancestor = ownerRetirementByOwner.get(parent);
      if (ancestor && !ancestor.teardownFinished && parent.state === "cleaning") {
        this.destroy(reason, ancestor);
        return ancestor;
      }
    }
    const operation = makeOwnerRetirementOperation(this, mode, reportSynchronous);
    bindOwnerRetirementAliases(this, operation);
    if (mode === "sync")
      observeSyncRetirementPromise(operation);
    registerOwnerRetirement(operation);
    this.destroy(reason, operation, closeAdmission);
    operation.teardownFinished = true;
    if (operation.mode === "sync" && operation.reportSynchronous && !operation.synchronousReported && operation.synchronousFailures.length) {
      operation.synchronousReported = true;
      const report = reportRetirementFailures(operation, operation.failures.filter((failure) => !failure.asynchronous));
      finishOwnerRetirement(operation);
      if (report.threw)
        throw report.reason;
    }
    finishOwnerRetirement(operation);
    return operation;
  }
  destroy(reason, operation, closeAdmission) {
    const existing = ownerRetirementByOwner.get(this);
    const wasRetiring = this.state === "cleaning" || this.state === "destroyed";
    if (existing && existing !== operation) {
      bindOwnerRetirementAliases(this, existing);
      dependOnOwnerRetirement(operation, existing);
      return;
    }
    if (!wasRetiring) {
      bindOwnerRetirementAliases(this, operation);
      this.state = "cleaning";
    }
    if (wasRetiring)
      return;
    if (closeAdmission) {
      try {
        closeAdmission();
      } catch (error) {
        recordCleanupFailure(operation, error);
      }
    }
    try {
      this.controller.abort(reason);
    } catch (error) {
      recordCleanupFailure(operation, error);
    }
    for (const cleanup of this.cleanups.splice(0).reverse())
      this.invokeCleanup(cleanup, operation);
    for (const child of this.children.slice()) {
      try {
        child.destroy(reason, operation);
      } catch (error) {
        recordCleanupFailure(operation, error);
      }
    }
    for (const release of this.releases.splice(0).reverse())
      this.invokeRelease(release, operation);
    if (this.styleLifecycle) {
      const binding = this.styleLifecycle;
      this.styleLifecycle = undefined;
      try {
        binding.lifecycle.released(this, binding.ownerId);
      } catch (error) {
        recordCleanupFailure(operation, error);
      }
    }
    for (const node of this.nodes) {
      try {
        node.parentNode?.removeChild(node);
      } catch (error) {
        recordCleanupFailure(operation, error);
      }
    }
    this.nodes.clear();
    this.publicationChecks.clear();
    this.commits.length = 0;
    resourceLifecycles.delete(this);
    this.state = "destroyed";
    if (this.parentOwner) {
      const index = this.parentOwner.children.indexOf(this);
      if (index >= 0)
        this.parentOwner.children.splice(index, 1);
    }
  }
  invokeCleanup(cleanup, operation) {
    const slot = {
      asynchronous: false,
      incomplete: false,
      state: "pending"
    };
    operation.failures.push(slot);
    try {
      observeCleanupReturn(operation, slot, runCleanup(cleanup));
    } catch (reason) {
      recordCleanupFailureAtSlot(operation, slot, reason);
    }
  }
  invokeRelease(release, operation) {
    const slot = {
      asynchronous: false,
      incomplete: false,
      state: "pending"
    };
    operation.failures.push(slot);
    try {
      observeCleanupReturn(operation, slot, release());
    } catch (reason) {
      recordCleanupFailureAtSlot(operation, slot, reason);
    }
  }
}
function disposeOwnerWithAdmissionClose(owner, mode, reason, closeAdmission) {
  return owner[closeOwnerAdmission](mode, reason, closeAdmission);
}
function registerOwnerDisposalPromiseAlias(owner, alias) {
  if (!actualOwnerInstances.has(owner))
    throw new TypeError("Owner disposal aliases require an actual Runtime Owner");
  if ((typeof alias !== "object" || alias === null) && typeof alias !== "function")
    throw new TypeError("Owner disposal aliases require a Promise object");
  const operation = ownerRetirementByOwner.get(owner);
  if (operation) {
    ownerRetirementByPromise.set(alias, operation);
    return;
  }
  const aliases = ownerRetirementAliasesByOwner.get(owner) ?? new Set;
  aliases.add(alias);
  ownerRetirementAliasesByOwner.set(owner, aliases);
}
function disposeOwnerSyncPreservingFailure(owner, originalFailure) {
  try {
    owner.disposeSync(originalFailure);
  } catch (cleanupFailure) {
    throw new AggregateError([originalFailure, cleanupFailure], "Operation and synchronous cleanup reporting both failed");
  }
}
function registerOwnerResourceLifecycle(owner, lifecycle) {
  owner.assertActive();
  if (owner.state !== "building" && owner.state !== "mounted" && owner.state !== "suspended")
    throw new RenderFault("owner-resource-state", "Owner resources require a building, mounted, or suspended component");
  const lifecycles = resourceLifecycles.get(owner) ?? new Set;
  lifecycles.add(lifecycle);
  resourceLifecycles.set(owner, lifecycles);
  let registered = true;
  const unregister = () => {
    if (!registered)
      return;
    registered = false;
    lifecycles.delete(lifecycle);
    if (lifecycles.size === 0 && resourceLifecycles.get(owner) === lifecycles)
      resourceLifecycles.delete(owner);
  };
  if (owner.state === "suspended") {
    try {
      lifecycle.suspended();
    } catch (error) {
      unregister();
      throw error;
    }
  }
  return unregister;
}
function suspendOwnerResources(owner) {
  const errors = [];
  for (const lifecycle of resourceLifecycles.get(owner) ?? []) {
    if (owner.state !== "suspended")
      break;
    try {
      lifecycle.suspended();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length)
    throw new AggregateError(errors, "Owner resource suspension failed");
}
function resumeOwnerResources(owner) {
  const errors = [];
  for (const lifecycle of resourceLifecycles.get(owner) ?? []) {
    if (owner.state !== "mounted")
      break;
    try {
      lifecycle.resumed();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length)
    throw new AggregateError(errors, "Owner resource resumption failed");
}
function runCleanup(cleanup) {
  const priorRenderOwners = renderOwners.splice(0);
  cleanupDepth++;
  try {
    return Signal.subtle.untrack(() => withoutWrites(cleanup));
  } finally {
    cleanupDepth--;
    renderOwners.push(...priorRenderOwners);
  }
}
function reportFault(owner, error) {
  let current = owner;
  let failure = error;
  while (current) {
    if (current.errorHandler) {
      try {
        current.errorHandler(failure);
        return;
      } catch (error) {
        failure = error;
      }
    }
    current = current.parent;
  }
  owner.context.onError(failure);
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/binding.js
var records = new WeakMap;
var endpoints = new WeakMap;
var elementObservers = new WeakMap;
var detachedDocumentElementBrands = new WeakMap;
function suspendBindings(owner) {
  for (const binding of elementObservers.get(owner) ?? [])
    binding.observer.disconnect();
}
function resumeBindings(owner) {
  for (const binding of elementObservers.get(owner) ?? []) {
    if (!owner.isCommitted())
      continue;
    binding.check();
    if (binding.record.attachment?.target === binding.element)
      binding.observe();
  }
}
function getRecord(binding) {
  const record = records.get(binding);
  if (!record)
    throw new RenderFault("binding-invalid", "Expected a Hesperia binding");
  return record;
}
function isRequiredBinding(binding) {
  if (binding === undefined)
    return false;
  if (typeof binding !== "function")
    throw new RenderFault("binding-invalid", "Expected a Hesperia binding");
  return !getRecord(binding).optional;
}
function attach(binding, owner, target) {
  const record = getRecord(binding);
  record.creator.assertActive();
  owner.assertActive();
  if (record.attachment) {
    throw new RenderFault("binding-duplicate", "A binding cannot attach to multiple live targets");
  }
  const attachment = { owner, target };
  record.attachment = attachment;
  record.published = false;
  owner.onRelease(() => {
    if (record.attachment !== attachment)
      return;
    record.attachment = undefined;
    record.published = false;
    if (record.optional)
      record.value.set(undefined);
    else if (record.creator.state === "mounted")
      owner.context.scheduler.requestEffects();
  });
  return record;
}
function attachComponentBinding(binding, owner) {
  let current = binding;
  let record = attach(binding, owner, owner);
  let attachment = record.attachment;
  let published;
  let hasPublished = false;
  const read = () => current();
  read.set = (value) => {
    owner.assertActive();
    if (record.attachment !== attachment) {
      throw new RenderFault("binding-stale", "The binding publication endpoint is stale");
    }
    if (value === undefined) {
      throw new RenderFault("binding-publication", "A component must publish a defined interface");
    }
    published = value;
    hasPublished = true;
    record.published = true;
    record.value.set(exposePublishedValue(value, owner));
  };
  endpoints.set(read, {
    reassign(next) {
      owner.assertActive();
      if (next === current)
        return;
      const nextRecord = getRecord(next);
      nextRecord.creator.assertActive();
      if (nextRecord.attachment)
        throw new RenderFault("binding-duplicate", "A binding cannot attach to multiple live targets");
      record.attachment = undefined;
      record.published = false;
      if (record.optional)
        record.value.set(undefined);
      else if (record.creator.state === "mounted")
        owner.context.scheduler.requestEffects();
      current = next;
      record = attach(current, owner, owner);
      attachment = record.attachment;
      if (hasPublished)
        read.set(published);
    }
  });
  return read;
}
function reassignComponentBinding(endpoint, binding) {
  const state = endpoints.get(endpoint);
  if (!state)
    throw new RenderFault("binding-invalid", "Expected an attached component endpoint");
  state.reassign(binding);
}
function attachElementBinding(binding, owner, element) {
  const record = attach(binding, owner, element);
  record.published = true;
  record.value.set(element);
  const Observer = owner.context.document.defaultView?.MutationObserver;
  if (!Observer)
    throw new RenderFault("dom-observer", "The document has no MutationObserver");
  const bindingObserver = {
    owner,
    element,
    record,
    observer: new Observer(() => {
      if (!owner.isCommitted() || record.attachment?.target !== element)
        return;
      if (!owner.context.container.contains(element)) {
        bindingObserver.check();
      }
    }),
    observe() {
      bindingObserver.observer.observe(owner.context.container, { childList: true, subtree: true });
    },
    check() {
      if (record.attachment?.target !== element || owner.state === "suspended")
        return;
      if (owner.context.container.contains(element))
        return;
      bindingObserver.observer.disconnect();
      record.attachment = undefined;
      record.published = false;
      if (record.optional)
        record.value.set(undefined);
      reportFault(owner, new RenderFault("binding-removed", "A bound element was removed from its rendered tree"));
    }
  };
  bindingObserver.observe();
  const observers = elementObservers.get(owner) ?? new Set;
  observers.add(bindingObserver);
  elementObservers.set(owner, observers);
  owner.onRelease(() => {
    bindingObserver.observer.disconnect();
    observers.delete(bindingObserver);
  });
}
function exposePublishedValue(value, owner) {
  const ElementConstructor = owner.context.document.defaultView?.Element;
  if (ElementConstructor) {
    if (value instanceof ElementConstructor)
      return value;
  } else if (isElementInDetachedDocument(value, owner.context.document)) {
    return value;
  }
  return guardExposed(value, owner);
}
function isElementInDetachedDocument(value, document) {
  try {
    if ((typeof value !== "object" || value === null) && typeof value !== "function")
      return false;
    const brand = detachedDocumentElementBrand(document);
    if (!brand || !hasPrototype(value, brand.prototype))
      return false;
    Reflect.apply(brand.matches, value, ["*"]);
    return true;
  } catch {
    return false;
  }
}
function detachedDocumentElementBrand(document) {
  const cached = detachedDocumentElementBrands.get(document);
  if (cached !== undefined)
    return cached ?? undefined;
  try {
    const htmlElement = document.createElement("div");
    const svgElement = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const svgPrototypes = new Set;
    for (let prototype = Object.getPrototypeOf(svgElement);prototype; prototype = Object.getPrototypeOf(prototype))
      svgPrototypes.add(prototype);
    let elementPrototype = Object.getPrototypeOf(htmlElement);
    while (elementPrototype && !svgPrototypes.has(elementPrototype))
      elementPrototype = Object.getPrototypeOf(elementPrototype);
    if (!elementPrototype) {
      detachedDocumentElementBrands.set(document, null);
      return;
    }
    const brand = { prototype: elementPrototype, matches: htmlElement.matches };
    detachedDocumentElementBrands.set(document, brand);
    return brand;
  } catch {
    detachedDocumentElementBrands.set(document, null);
    return;
  }
}
function hasPrototype(value, expected) {
  for (let prototype = Object.getPrototypeOf(value);prototype; prototype = Object.getPrototypeOf(prototype))
    if (prototype === expected)
      return true;
  return false;
}
function guardExposed(value, owner) {
  const cache = new WeakMap;
  function wrap(input) {
    if ((typeof input !== "object" || input === null) && typeof input !== "function")
      return input;
    const object = input;
    const existing = cache.get(object);
    if (existing)
      return existing;
    const facade = typeof input === "function" ? function(...args) {
      owner.assertReadable();
      return Reflect.apply(input, this, args);
    } : Object.create(null);
    cache.set(object, facade);
    const properties = new Map;
    let prototype = object;
    while (prototype && prototype !== Object.prototype && prototype !== Function.prototype) {
      for (const key of Reflect.ownKeys(prototype)) {
        if (!properties.has(key))
          properties.set(key, Object.getOwnPropertyDescriptor(prototype, key));
      }
      prototype = Object.getPrototypeOf(prototype);
    }
    for (const [property, descriptor] of properties) {
      const ownDescriptor = Object.getOwnPropertyDescriptor(facade, property);
      if (ownDescriptor && !ownDescriptor.configurable)
        continue;
      Object.defineProperty(facade, property, {
        enumerable: descriptor.enumerable ?? false,
        configurable: false,
        get() {
          owner.assertReadable();
          const member = Reflect.get(object, property, object);
          if (typeof member === "function") {
            return (...args) => {
              owner.assertReadable();
              return Reflect.apply(member, object, args);
            };
          }
          return wrap(member);
        }
      });
    }
    return facade;
  }
  return wrap(value);
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/utils.js
function isNonNullObject(value) {
  return value !== null && typeof value === "object";
}
function isNonArrayObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/data/feed.js
var lifecycles = new WeakMap;
function suspendFeeds(owner) {
  for (const lifecycle of lifecycles.get(owner) ?? [])
    lifecycle.suspend();
}
function resumeFeeds(owner) {
  for (const lifecycle of lifecycles.get(owner) ?? [])
    lifecycle.resume();
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/scheduler.js
class Scheduler {
  root;
  works = new Map;
  renders = new Set;
  effects = new Map;
  pendingEffects = new Set;
  waiters = [];
  recreationCounts = new Map;
  rawReplacementCounts = new Map;
  flushCount = 0;
  reconciliationDepth = 0;
  domScheduled = false;
  effectScheduled = false;
  flushingDom = false;
  flushingEffects = false;
  constructor(root) {
    this.root = root;
  }
  render(owner, run, structural = false) {
    const task = this.createWork(owner, run, structural);
    if (structural && owner.deferStructural && owner.state === "building") {
      this.renders.add(task);
      return;
    }
    try {
      task.observer.track(() => runScheduledRenderContext(owner, run));
      task.initial = false;
    } catch (error) {
      if (!(error instanceof ResetRenderSuspension))
        throw error;
    }
  }
  effect(owner, run) {
    const task = this.createWork(owner, run);
    const effects = this.effects.get(owner) ?? [];
    effects.push(task);
    this.effects.set(owner, effects);
    this.pendingEffects.add(task);
    owner.onCleanup(() => {
      const cleanup = task.cleanup;
      task.cleanup = undefined;
      cleanup?.();
    });
    this.requestEffects();
  }
  requestEffects() {
    if (this.effectScheduled || this.flushingEffects || this.root.state !== "mounted")
      return;
    this.effectScheduled = true;
    queueMicrotask(() => {
      this.effectScheduled = false;
      this.flushEffects();
    });
  }
  settled() {
    if (!this.hasPendingWork())
      return Promise.resolve();
    return new Promise((resolve) => this.waiters.push(resolve));
  }
  reconcile(run) {
    this.reconciliationDepth++;
    try {
      return run();
    } finally {
      this.reconciliationDepth--;
      if (!this.reconciliationDepth)
        this.flushDom();
    }
  }
  flush() {
    this.flushDom();
  }
  suspend(root) {
    if (root.state !== "mounted")
      return;
    const owners = this.subtree(root);
    for (const owner of owners)
      owner.state = "suspended";
    const errors = [];
    for (const owner of owners) {
      try {
        owner.suspendStyles();
      } catch (error) {
        errors.push(error);
      }
      try {
        suspendBindings(owner);
      } catch (error) {
        errors.push(error);
      }
      try {
        suspendFeeds(owner);
      } catch (error) {
        errors.push(error);
      }
      for (const task of this.tasks(owner)) {
        this.renders.delete(task);
        this.pendingEffects.delete(task);
        task.observer?.dispose();
        task.observer = undefined;
        if (task.cleanup) {
          const cleanup = task.cleanup;
          task.cleanup = undefined;
          try {
            runCleanup(cleanup);
          } catch (error) {
            errors.push(error);
          }
        }
      }
    }
    for (const owner of owners.slice().reverse()) {
      if (owner.state !== "suspended")
        continue;
      try {
        suspendOwnerResources(owner);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      reportFault(root, new AggregateError(errors, "Component suspension failed"));
  }
  resume(root) {
    if (root.state !== "suspended")
      return;
    let ancestor = root.parent;
    while (ancestor) {
      if (ancestor.state !== "mounted")
        throw new RenderFault("owner-state", "A suspended owner cannot resume beneath an inactive parent");
      ancestor = ancestor.parent;
    }
    const owners = this.subtree(root);
    for (const owner of owners)
      owner.state = "mounted";
    const resourceErrors = [];
    for (const owner of owners) {
      try {
        owner.resumeStyles();
      } catch (error) {
        resourceErrors.push(error);
      }
      try {
        resumeBindings(owner);
      } catch (error) {
        resourceErrors.push(error);
      }
      try {
        resumeFeeds(owner);
      } catch (error) {
        resourceErrors.push(error);
      }
      for (const task of this.tasks(owner)) {
        task.observer = this.makeObserver(task);
        if (task.owner.state !== "mounted")
          continue;
        if (this.renders.has(task))
          this.renders.delete(task);
        if (this.effects.get(owner)?.includes(task)) {
          task.initial = true;
          this.pendingEffects.add(task);
        } else {
          try {
            task.observer.track(() => runScheduledRenderContext(task.owner, task.run));
            task.initial = false;
          } catch (error) {
            if (!(error instanceof ResetRenderSuspension)) {
              try {
                reportFault(task.owner, error);
              } catch (deliveryError) {
                resourceErrors.push(deliveryError);
              }
            }
          }
        }
      }
    }
    for (const owner of owners) {
      if (owner.state !== "mounted")
        continue;
      try {
        resumeOwnerResources(owner);
      } catch (error) {
        resourceErrors.push(error);
      }
    }
    this.requestEffects();
    if (resourceErrors.length)
      reportFault(root, new AggregateError(resourceErrors, "Component resource resumption failed"));
  }
  requestRawReplacement(owner) {
    const count = (this.rawReplacementCounts.get(owner.identity) ?? 0) + 1;
    this.rawReplacementCounts.set(owner.identity, count);
    if (count === 2)
      owner.context.warn(`Second raw HTML replacement of ${owner.identity} in one render frame`);
  }
  requestRecreation(owner) {
    const count = (this.recreationCounts.get(owner.identity) ?? 0) + 1;
    if (count >= 3)
      throw new RenderFault("recreation-limit", `Third recreation of ${owner.identity} in one render frame`);
    this.recreationCounts.set(owner.identity, count);
    if (count === 2)
      owner.context.warn(`Second recreation of ${owner.identity} in one render frame`);
  }
  createWork(owner, run, structural = false) {
    owner.assertActive();
    const work = {
      owner,
      run,
      observer: undefined,
      initial: true,
      active: true,
      cleanup: undefined,
      structural
    };
    work.observer = this.makeObserver(work);
    const works = this.works.get(owner) ?? [];
    works.push(work);
    this.works.set(owner, works);
    owner.onRelease(() => {
      work.active = false;
      work.observer?.dispose();
      work.observer = undefined;
      this.renders.delete(work);
      this.pendingEffects.delete(work);
      this.effects.delete(owner);
      const remaining = this.works.get(owner);
      if (remaining) {
        const index = remaining.indexOf(work);
        if (index >= 0)
          remaining.splice(index, 1);
        if (remaining.length === 0)
          this.works.delete(owner);
      }
    });
    return work;
  }
  permitRun(task) {
    if (!task.active || task.observer === undefined || task.owner.state === "suspended" || task.owner.state === "cleaning" || task.owner.state === "destroyed")
      return false;
    return true;
  }
  beginPass() {
    if (++this.flushCount <= 64)
      return true;
    for (const task of new Set([...this.renders, ...this.pendingEffects])) {
      task.active = false;
      task.observer?.dispose();
      task.observer = undefined;
    }
    this.renders.clear();
    this.pendingEffects.clear();
    reportFault(this.root, new RenderFault("render-cycle", "Reactive work exceeded 64 successive flushes"));
    return false;
  }
  flushDom(effectPassStart = false) {
    if (this.flushingDom || this.reconciliationDepth)
      return;
    this.flushingDom = true;
    try {
      while (this.renders.size) {
        const batch = [...this.renders].filter((task) => !this.flushingEffects || effectPassStart || !task.structural);
        if (!batch.length)
          break;
        if (!this.flushingEffects && !this.beginPass())
          break;
        for (const task of batch)
          this.renders.delete(task);
        for (const task of batch) {
          if (!this.permitRun(task))
            continue;
          try {
            if (task.initial) {
              task.observer?.track(() => runScheduledRenderContext(task.owner, task.run));
              task.initial = false;
            } else if (task.observer?.check())
              task.observer.track(() => runScheduledRenderContext(task.owner, task.run));
          } catch (error) {
            if (!(error instanceof ResetRenderSuspension))
              reportFault(task.owner, error);
          }
        }
      }
    } finally {
      this.flushingDom = false;
      this.finishIfSettled();
    }
  }
  visit(owner, run) {
    for (const child of owner.children.slice())
      this.visit(child, run);
    run(owner);
  }
  flushEffects() {
    if (this.flushingEffects)
      return;
    this.flushingEffects = true;
    try {
      if (!this.beginPass())
        return;
      this.flushDom(true);
      const ordered = [];
      this.visit(this.root, (owner) => {
        if (!owner.isCommitted())
          return;
        for (const task of this.effects.get(owner) ?? []) {
          if (this.pendingEffects.has(task))
            ordered.push(task);
        }
      });
      for (const task of ordered) {
        if (!task.owner.isCommitted())
          continue;
        this.pendingEffects.delete(task);
        if (!this.permitRun(task))
          continue;
        try {
          if (!task.initial && !task.observer?.check())
            continue;
          const cleanup = task.cleanup;
          task.cleanup = undefined;
          if (cleanup)
            runCleanup(cleanup);
          task.initial = false;
          const result = task.observer?.track(task.run);
          if (typeof result === "function")
            task.cleanup = result;
          else if (result && typeof result === "object" && "then" in result) {
            throw new RenderFault("async-effect", "Effects must return synchronously");
          }
        } catch (error) {
          reportFault(task.owner, error);
        }
      }
      this.visit(this.root, (owner) => {
        for (const check of owner.publicationChecks) {
          try {
            check();
          } catch (error) {
            reportFault(owner, error);
          }
        }
      });
    } finally {
      this.flushingEffects = false;
      if (this.hasRunnableEffects() || this.renders.size)
        this.requestEffects();
      this.finishIfSettled();
    }
  }
  hasPendingWork() {
    return this.domScheduled || this.effectScheduled || this.flushingDom || this.flushingEffects || this.reconciliationDepth > 0 || this.renders.size > 0 || this.hasRunnableEffects();
  }
  hasRunnableEffects() {
    return [...this.pendingEffects].some((task) => task.active && task.owner.isCommitted());
  }
  makeObserver(task) {
    return createObserver({
      notify: () => {
        if (task.active) {
          if (task.owner.state === "suspended")
            return;
          if (this.effects.get(task.owner)?.includes(task)) {
            this.pendingEffects.add(task);
            this.requestEffects();
          } else {
            this.renders.add(task);
            if (!this.domScheduled) {
              this.domScheduled = true;
              afterPropagation(() => {
                this.domScheduled = false;
                this.flushDom();
              });
            }
          }
        }
      }
    });
  }
  tasks(owner) {
    return [...this.works.get(owner) ?? []];
  }
  subtree(root) {
    const owners = [];
    const visit = (owner) => {
      owners.push(owner);
      for (const child of owner.children.slice())
        visit(child);
    };
    visit(root);
    return owners;
  }
  finishIfSettled() {
    if (this.hasPendingWork())
      return;
    this.recreationCounts.clear();
    this.rawReplacementCounts.clear();
    this.flushCount = 0;
    for (const resolve of this.waiters.splice(0))
      resolve();
  }
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/project-policy.js
var definitionPolicies = new WeakMap;
var rootPolicies = new WeakMap;
function installRootProjectPolicy(root, definition) {
  if (root.parent !== null)
    throw new RenderFault("project-policy-root", "Project policy can only be installed on a runtime root");
  const value = definitionPolicies.get(definition) ?? false;
  const previous = rootPolicies.get(root);
  if (previous !== undefined || rootPolicies.has(root)) {
    if (previous !== value)
      throw new RenderFault("project-policy-conflict", "A runtime root already has another project policy");
    return;
  }
  rootPolicies.set(root, value);
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/components.js
var definitions = new WeakMap;
var dynamicValue = Symbol("hesperia.dynamic");
var componentValueAccessors = new WeakSet;
function dynamic(read) {
  return { [dynamicValue]: true, read };
}
function isDynamic(value) {
  return typeof value === "object" && value !== null && dynamicValue in value;
}
function defineComponent(factory, options = {}) {
  const definition = () => {
    throw new RenderFault("component-direct-call", "Components must be reached through JSX");
  };
  definitions.set(definition, { factory, options });
  return definition;
}
function prepareComponent(definition, incoming) {
  const entry = definitions.get(definition);
  if (!entry)
    throw new RenderFault("component-uncompiled", "Expected a compiled Hesperia component");
  const entries = Object.entries(incoming).map(([name, value]) => Object.freeze([name, isDynamic(value) ? value.read() : value]));
  const values = new Map(entries);
  const schema = new Map(Object.entries(entry.options.props ?? {}));
  for (const name of entry.options.requiredProps ?? []) {
    if (!schema.has(name))
      schema.set(name, { kind: name === "bind" ? "binding" : "value", optional: false });
  }
  for (const [name, value] of entries) {
    if (name === "key" || schema.has(name))
      continue;
    schema.set(name, {
      kind: name === "bind" ? "binding" : typeof value === "function" ? "callback" : "value",
      optional: true
    });
  }
  for (const [name, slot] of schema) {
    if (!slot.optional && !values.has(name)) {
      throw new RenderFault("prop-missing", `Missing required prop ${name}`);
    }
    const value = values.get(name);
    if (slot.kind === "callback" && value !== undefined && typeof value !== "function") {
      throw new RenderFault("prop-invalid", `Callback prop ${name} must be callable`);
    }
    if (slot.kind === "binding" && value !== undefined && typeof value !== "function") {
      throw new RenderFault("prop-invalid", `Binding prop ${name} must be a Hesperia binding`);
    }
  }
  return { definition, entries: Object.freeze(entries), schema };
}
function instantiateComponent(owner, prepared, awaited = false) {
  const entry = definitions.get(prepared.definition);
  const values = new Map(prepared.entries);
  const checkAsync = () => {
    if (!owner.asyncBoundary || owner.asyncBoundary.owner.state === "cleaning" || owner.asyncBoundary.owner.state === "destroyed") {
      throw new RenderFault("async-boundary", "An async component requires an enclosing async boundary");
    }
    if (!awaited && isRequiredBinding(values.get("bind"))) {
      throw new RenderFault("async-binding", "A required binding cannot attach to an independently loading async component");
    }
  };
  if (entry.options.async || entry.factory.constructor.name === "AsyncFunction")
    checkAsync();
  const props = {};
  const slots = new Map;
  for (const [name, schema] of prepared.schema) {
    if (name === "key")
      continue;
    const value = values.get(name);
    let bodyValue;
    let source;
    const slot = { schema, current: value, bodyValue: undefined };
    if (schema.kind === "plain") {
      bodyValue = value;
    } else if (schema.kind === "binding") {
      bodyValue = value === undefined ? undefined : attachComponentBinding(value, owner);
    } else if (schema.kind === "callback") {
      bodyValue = value === undefined ? undefined : function(...args) {
        owner.assertReadable();
        return Reflect.apply(slot.current, this, args);
      };
    } else {
      source = signal(value);
      const readable = source;
      const read = () => {
        owner.assertReadable();
        return readable.get();
      };
      componentValueAccessors.add(read);
      bodyValue = read;
    }
    Object.assign(slot, { bodyValue, ...source ? { source } : {} });
    Object.defineProperty(props, name, {
      value: bodyValue,
      enumerable: true,
      configurable: true,
      writable: true
    });
    slots.set(name, slot);
  }
  try {
    let output = runRenderContext(owner, () => runComponentBody(() => entry.factory(owner, props)));
    if (output && typeof output === "object" && "then" in output) {
      try {
        checkAsync();
      } catch (error) {
        Promise.resolve(output).catch(() => {
          return;
        });
        throw error;
      }
      owner.commitDeferred = true;
      output = Promise.resolve(output).then((value) => {
        owner.assertActive();
        owner.executingBody = false;
        owner.commitDeferred = false;
        return value;
      }, (error) => {
        owner.executingBody = false;
        throw error;
      });
    } else {
      owner.executingBody = false;
    }
    return { owner, definition: prepared.definition, output, props, slots };
  } catch (error) {
    owner.executingBody = false;
    disposeOwnerSyncPreservingFailure(owner, error);
    throw error;
  }
}
function canPublishComponent(instance, prepared) {
  return canPublishComponentExcept(instance, prepared, new Set);
}
function canPublishComponentExcept(instance, prepared, ignored) {
  if (instance.owner.state === "cleaning" || instance.owner.state === "destroyed") {
    return false;
  }
  const next = new Map(prepared.entries);
  for (const [name, schema] of prepared.schema) {
    const slot = instance.slots.get(name);
    if (!slot || slot.schema.kind !== schema.kind) {
      return false;
    }
  }
  for (const [name, slot] of instance.slots) {
    const descriptor = Object.getOwnPropertyDescriptor(instance.props, name);
    if (!descriptor || !("value" in descriptor) || descriptor.value !== slot.bodyValue) {
      return false;
    }
    if (ignored.has(name))
      continue;
    const value = next.get(name);
    if (slot.schema.kind === "plain" && !Object.is(value, slot.current))
      return false;
    if (slot.schema.kind === "binding" && value === undefined !== (slot.current === undefined))
      return false;
    if (slot.schema.kind === "callback" && value === undefined !== (slot.current === undefined))
      return false;
  }
  return true;
}
function publishComponent(instance, prepared) {
  const next = new Map(prepared.entries);
  for (const [name, slot] of instance.slots) {
    const value = next.get(name);
    if (slot.schema.kind === "binding" && value !== slot.current && value !== undefined) {
      reassignComponentBinding(slot.bodyValue, value);
    }
    slot.current = value;
    slot.source?.set(value);
  }
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/style.js
var physicalGroups = new WeakMap;
var physicalHeads = new WeakMap;
var entryMountBindings = new WeakMap;
var selectedRootRuntimes = new WeakMap;
function isCurrentHead(head) {
  return head.ownerDocument.head === head;
}
function findRoot(owner) {
  let root = owner;
  while (root.parent)
    root = root.parent;
  return root;
}
function includesOwner(owner, root) {
  for (let current = owner;current; current = current.parent) {
    if (current === root)
      return true;
  }
  return false;
}
function sameStringArray(left, right) {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}
function normalizePlan(plan) {
  const assets = new Map;
  for (const asset of plan.assets) {
    if (!asset.id || !asset.revision || !asset.href)
      throw new RenderFault("style-plan", "Every stylesheet needs an id, revision, and URL");
    if (assets.has(asset.id))
      throw new RenderFault("style-plan", `Duplicate stylesheet id ${asset.id}`);
    assets.set(asset.id, Object.freeze({ ...asset }));
  }
  const owners = new Map;
  for (const binding of plan.owners) {
    if (owners.has(binding.ownerId))
      throw new RenderFault("style-plan", `Duplicate stylesheet owner ${binding.ownerId}`);
    const styles = [...binding.styles];
    if (new Set(styles).size !== styles.length)
      throw new RenderFault("style-plan", `Owner ${binding.ownerId} repeats a stylesheet`);
    for (const id of styles) {
      if (!assets.has(id))
        throw new RenderFault("style-plan", `Owner ${binding.ownerId} references unknown style ${id}`);
    }
    owners.set(binding.ownerId, Object.freeze(styles));
  }
  const entries = new Map;
  for (const entry of plan.entries) {
    if (entries.has(entry.entryId))
      throw new RenderFault("style-plan", `Duplicate stylesheet entry ${entry.entryId}`);
    const closure = [...entry.closure];
    if (new Set(closure).size !== closure.length)
      throw new RenderFault("style-plan", `Entry ${entry.entryId} repeats a stylesheet`);
    for (const id of closure) {
      if (!assets.has(id))
        throw new RenderFault("style-plan", `Entry ${entry.entryId} references unknown style ${id}`);
    }
    entries.set(entry.entryId, Object.freeze(closure));
  }
  const compositions = new Map;
  for (const composition of plan.compositions) {
    if (compositions.has(composition.compositionId))
      throw new RenderFault("style-plan", `Duplicate stylesheet composition ${composition.compositionId}`);
    const merged = [];
    const seen = new Set;
    for (const entryId of composition.entries) {
      const closure = entries.get(entryId);
      if (!closure)
        throw new RenderFault("style-plan", `Composition ${composition.compositionId} references unknown entry ${entryId}`);
      for (const id of closure) {
        if (seen.has(id))
          continue;
        seen.add(id);
        merged.push(id);
      }
    }
    if (!sameStringArray(merged, composition.styles))
      throw new RenderFault("style-plan", `Composition ${composition.compositionId} does not match its ordered entry closures`);
    compositions.set(composition.compositionId, Object.freeze({
      compositionId: composition.compositionId,
      entries: Object.freeze([...composition.entries]),
      styles: Object.freeze([...composition.styles])
    }));
  }
  return { assets, owners, entries, compositions };
}
function physicalKey(styles) {
  return JSON.stringify(styles.map(({ id, revision, href, link }) => [id, revision, href, link]));
}
function linkLoad(link, asset) {
  return new Promise((resolve, reject) => {
    const clean = () => {
      link.removeEventListener("load", loaded);
      link.removeEventListener("error", failed);
    };
    const loaded = () => {
      clean();
      if (!link.sheet) {
        reject(new RenderFault("stylesheet-load", `Stylesheet ${asset.href} loaded without a usable CSSStyleSheet`));
      } else
        resolve();
    };
    const failed = () => {
      clean();
      reject(new RenderFault("stylesheet-load", `Stylesheet ${asset.href} failed to load`));
    };
    link.addEventListener("load", loaded, { once: true });
    link.addEventListener("error", failed, { once: true });
  });
}
function registryFor(head) {
  let heads = physicalHeads.get(head.ownerDocument);
  if (!heads) {
    heads = new Set;
    physicalHeads.set(head.ownerDocument, heads);
  }
  heads.add(head);
  let groups = physicalGroups.get(head);
  if (!groups) {
    groups = new Map;
    physicalGroups.set(head, groups);
  }
  return groups;
}
function createPhysicalGroup(head, styles) {
  const key = physicalKey(styles);
  const registry = registryFor(head);
  const existing = registry.get(key);
  if (existing && existing.status !== "failed" && existing.status !== "cancelled")
    return existing;
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  ready.catch(() => {
    return;
  });
  const links = styles.map(() => head.ownerDocument.createElement("link"));
  const group = {
    head,
    key,
    styles: Object.freeze([...styles]),
    links: Object.freeze(links),
    enabled: new Map(styles.map(({ id }) => [id, false])),
    activeRefs: new Map,
    selectedRoots: new Map,
    leases: new Set,
    ready,
    status: styles.length === 0 ? "ready" : "loading",
    failure: undefined,
    retained: 0,
    resolveReady,
    rejectReady
  };
  registry.set(key, group);
  if (!styles.length) {
    resolveReady();
    return group;
  }
  const loads = links.map((link, index) => {
    const asset = styles[index];
    link.rel = asset.link?.rel ?? "stylesheet";
    for (const [name, value] of Object.entries(asset.link?.requestAttributes ?? {}))
      link.setAttribute(name, value);
    if (asset.link?.title !== undefined)
      link.title = asset.link.title;
    link.media = "not all";
    link.setAttribute("data-hesperia-style-id", asset.id);
    link.setAttribute("data-hesperia-style-revision", asset.revision);
    link.href = asset.href;
    const loaded = linkLoad(link, asset);
    head.appendChild(link);
    return loaded;
  });
  Promise.all(loads).then(() => {
    if (group.status !== "loading")
      return;
    for (const [index, asset] of styles.entries())
      if (asset.link?.disabled)
        links[index].disabled = true;
    group.status = "ready";
    group.resolveReady();
  }, (error) => {
    if (group.status !== "loading")
      return;
    group.status = "failed";
    group.failure = error;
    group.rejectReady(error);
    removePhysicalGroup(group);
  });
  return group;
}
function removePhysicalGroup(group) {
  const registry = physicalGroups.get(group.head);
  if (registry?.get(group.key) === group) {
    registry.delete(group.key);
    if (!registry.size)
      physicalGroups.delete(group.head);
  }
  for (const link of group.links)
    link.parentNode?.removeChild(link);
}
function maybeCollectGroup(group) {
  if (group.retained || group.selectedRoots.size)
    return;
  if ([...group.activeRefs.values()].some((count) => count > 0))
    return;
  if (group.status === "loading") {
    group.status = "cancelled";
    group.failure = new RenderFault("stylesheet-cancelled", "Stylesheet preparation was released");
    group.rejectReady(group.failure);
  }
  removePhysicalGroup(group);
}
function groupFor(state, head, ids, plan = state.plan) {
  if (!isCurrentHead(head))
    throw new RenderFault("style-head-replaced", "Stylesheets require the target Document's current head");
  retireDisconnectedHeads(head.ownerDocument, head);
  const styles = ids.map((id) => {
    const asset = plan.assets.get(id);
    if (!asset)
      throw new RenderFault("style-plan", `Unknown stylesheet ${id}`);
    return asset;
  });
  return createPhysicalGroup(head, styles);
}
function retainGroup(state, group, role) {
  group.retained++;
  const record = { state, role, group, released: false };
  state.leases.add(record);
  group.leases.add(record);
  return record;
}
function releaseRecord(record) {
  if (record.released)
    return;
  record.released = true;
  record.state.leases.delete(record);
  const { group } = record;
  group.leases.delete(record);
  if (group.retained > 0)
    group.retained--;
  maybeCollectGroup(group);
}
function setLinkEnabled(group, style, enabled) {
  const index = group.styles.findIndex((asset) => asset.id === style);
  if (index < 0)
    throw new RenderFault("style-vector", `Style ${style} is absent from its group`);
  if (group.enabled.get(style) === enabled)
    return;
  const link = group.links[index];
  const sheet = link.sheet;
  const asset = group.styles[index];
  if (!sheet && !asset.link?.disabled || link.parentNode !== group.head || group.status !== "ready") {
    throw new RenderFault("stylesheet-readiness", `Stylesheet ${style} is not ready in its target head`);
  }
  const media = enabled ? asset.link?.media ?? "all" : "not all";
  if (sheet)
    sheet.media.mediaText = media;
  else
    link.media = media;
  group.enabled.set(style, enabled);
}
function changeActiveRefs(group, refs, delta, deferMedia = false) {
  for (const [style, amount] of refs) {
    if (amount === 0)
      continue;
    if (!group.enabled.has(style))
      throw new RenderFault("style-vector", `Active owner requires style ${style} outside its vector`);
    const before = group.activeRefs.get(style) ?? 0;
    const after = before + delta * amount;
    if (after < 0)
      throw new RenderFault("style-refcount", `Style ${style} reference count became negative`);
    if (after)
      group.activeRefs.set(style, after);
    else
      group.activeRefs.delete(style);
    if (!deferMedia && before === 0 !== (after === 0))
      setLinkEnabled(group, style, after > 0);
  }
}
function refsForOwner(styles) {
  return new Map(styles.map((id) => [id, 1]));
}
function refsForRoot(state, root, group) {
  const available = new Set(group.styles.map(({ id }) => id));
  const refs = new Map;
  for (const binding of state.owners.values()) {
    if (!binding.active || !includesOwner(binding.owner, root))
      continue;
    for (const id of binding.styles) {
      if (!available.has(id)) {
        throw new RenderFault("style-vector", `Active Owner ${binding.ownerId} requires ${id}, absent from its prepared vector`);
      }
      refs.set(id, (refs.get(id) ?? 0) + 1);
    }
  }
  return refs;
}
function updateOwnerRefs(state, binding, delta) {
  const selection = state.selections.get(binding.root);
  if (!selection || !binding.styles.length)
    return;
  changeActiveRefs(selection.group, refsForOwner(binding.styles), delta);
  for (const id of binding.styles) {
    const count = selection.refs.get(id) ?? 0;
    const next = count + delta;
    if (next < 0)
      throw new RenderFault("style-refcount", `Owner style ${id} was released twice`);
    if (next)
      selection.refs.set(id, next);
    else
      selection.refs.delete(id);
  }
}
function deactivateRoot(state, root, deferMedia = false) {
  const selection = state.selections.get(root);
  if (!selection)
    return;
  state.selections.delete(root);
  selectedRootRuntimes.delete(root);
  changeActiveRefs(selection.group, selection.refs, -1, deferMedia || !isCurrentHead(selection.group.head));
  selection.group.selectedRoots.delete(root);
  maybeCollectGroup(selection.group);
}
function retireDisconnectedHeads(document, currentHead) {
  const heads = physicalHeads.get(document);
  if (!heads)
    return;
  for (const head of heads) {
    if (head === currentHead || isCurrentHead(head))
      continue;
    heads.delete(head);
    const registry = physicalGroups.get(head);
    if (!registry)
      continue;
    const groups = [...registry.values()];
    const attempts = new Set;
    for (const group of groups) {
      for (const lease of group.leases) {
        for (const attempt of lease.state.revisions) {
          if (attempt.head === head)
            attempts.add(attempt);
        }
      }
    }
    const reason = new RenderFault("style-head-replaced", "A stylesheet head was replaced before its resources were released");
    for (const attempt of attempts)
      attempt.cancel(reason);
    for (const group of groups) {
      for (const [root, state] of group.selectedRoots)
        deactivateRoot(state, root, true);
      for (const lease of group.leases)
        releaseRecord(lease);
      maybeCollectGroup(group);
    }
    physicalGroups.delete(head);
  }
  if (!heads.size)
    physicalHeads.delete(document);
}
function activateGroup(state, group, rootOwner) {
  rootOwner.assertActive();
  if (rootOwner.parent) {
    throw new RenderFault("style-root", "A stylesheet group must be selected by a mounted root Owner");
  }
  if (group.status !== "ready" || !isCurrentHead(group.head)) {
    throw new RenderFault("stylesheet-readiness", "A stylesheet group can be activated only after it is ready in the current head");
  }
  for (let index = 0;index < group.links.length; index++) {
    const link = group.links[index];
    if (link.parentNode !== group.head || index > 0 && group.links[index - 1].nextSibling !== link) {
      throw new RenderFault("stylesheet-position", "A loaded stylesheet group left its head positions");
    }
  }
  const selectedRuntime = selectedRootRuntimes.get(rootOwner);
  if (selectedRuntime && selectedRuntime !== state) {
    throw new RenderFault("style-runtime-root", "One mounted root cannot select groups from two compiled style plans");
  }
  const refs = refsForRoot(state, rootOwner, group);
  const current = state.selections.get(rootOwner);
  if (current?.group === group) {
    for (const [id, count] of current.refs) {
      const next = refs.get(id) ?? 0;
      if (count > next)
        changeActiveRefs(group, new Map([[id, count - next]]), -1);
    }
    for (const [id, count] of refs) {
      const previous = current.refs.get(id) ?? 0;
      if (count > previous)
        changeActiveRefs(group, new Map([[id, count - previous]]), 1);
    }
    current.refs.clear();
    for (const [id, count] of refs)
      current.refs.set(id, count);
    return;
  }
  if (!state.releaseBoundRoots.has(rootOwner)) {
    rootOwner.onRelease(() => deactivateRoot(state, rootOwner));
    state.releaseBoundRoots.add(rootOwner);
  }
  const next = { root: rootOwner, refs, group };
  group.selectedRoots.set(rootOwner, state);
  changeActiveRefs(group, refs, 1);
  state.selections.set(rootOwner, next);
  selectedRootRuntimes.set(rootOwner, state);
  if (current) {
    changeActiveRefs(current.group, current.refs, -1);
    current.group.selectedRoots.delete(rootOwner);
    maybeCollectGroup(current.group);
  }
}
function createLease(record) {
  return {
    activate(rootOwner) {
      if (record.released)
        throw new RenderFault("style-lease", "A released stylesheet lease cannot activate");
      activateGroup(record.state, record.group, rootOwner);
    },
    release() {
      releaseRecord(record);
    }
  };
}
function waitWithSignal(promise, signal) {
  if (!signal)
    return promise;
  if (signal.aborted)
    return Promise.reject(signal.reason ?? new RenderFault("cancelled", "Stylesheet wait aborted"));
  return new Promise((resolve, reject) => {
    const aborted = () => {
      signal.removeEventListener("abort", aborted);
      reject(signal.reason ?? new RenderFault("cancelled", "Stylesheet wait aborted"));
    };
    signal.addEventListener("abort", aborted, { once: true });
    promise.then(() => {
      signal.removeEventListener("abort", aborted);
      resolve();
    }, (error) => {
      signal.removeEventListener("abort", aborted);
      reject(error);
    });
  });
}
function sameTopology(left, right) {
  if (left.assets.size !== right.assets.size || left.owners.size !== right.owners.size)
    return false;
  if (left.entries.size !== right.entries.size || left.compositions.size !== right.compositions.size)
    return false;
  for (const id of left.assets.keys())
    if (!right.assets.has(id))
      return false;
  for (const [id, binding] of left.owners) {
    const next = right.owners.get(id);
    if (!next || !sameStringArray(binding, next))
      return false;
  }
  for (const [id, closure] of left.entries) {
    const next = right.entries.get(id);
    if (!next || !sameStringArray(closure, next))
      return false;
  }
  for (const [id, composition] of left.compositions) {
    const next = right.compositions.get(id);
    if (!next || !sameStringArray(composition.entries, next.entries) || !sameStringArray(composition.styles, next.styles))
      return false;
  }
  return true;
}
function assertSameTopology(current, next) {
  if (!sameTopology(current, next)) {
    throw new RenderFault("style-revision-topology", "A CSS-only revision cannot change style IDs, owners, module closures, or composition order");
  }
}
function makeRevisionHandle(attempt) {
  const release = () => {
    if (!attempt.active)
      return;
    attempt.active = false;
    attempt.state.revisions.delete(attempt);
    removeRevisionAbortListener(attempt);
    for (const lease of attempt.stagedLeases)
      releaseRecord(lease);
  };
  return {
    publish() {
      if (!attempt.active)
        throw new RenderFault("style-revision-stale", "The stylesheet revision is no longer current");
      if (attempt.id !== attempt.state.revisionAttemptId || attempt.baseVersion !== attempt.state.version) {
        release();
        throw new RenderFault("style-revision-stale", "A newer stylesheet revision superseded this one");
      }
      if (attempt.signal?.aborted) {
        release();
        throw attempt.signal.reason ?? new RenderFault("cancelled", "Stylesheet revision was aborted");
      }
      if (!isCurrentHead(attempt.head)) {
        release();
        throw new RenderFault("style-revision-head", "The stylesheet revision target head changed");
      }
      for (const group of attempt.staged.values()) {
        if (group.status !== "ready" || group.head !== attempt.head) {
          release();
          throw new RenderFault("stylesheet-readiness", "A staged stylesheet group is no longer ready");
        }
      }
      const state = attempt.state;
      const coveredVectors = new Set(attempt.staged.keys());
      const currentVectors = new Set;
      const vectorKey = (group) => JSON.stringify(group.styles.map(({ id }) => id));
      for (const lease of state.leases) {
        if (lease.role !== "revision" && lease.group.head === attempt.head)
          currentVectors.add(vectorKey(lease.group));
      }
      for (const selection of state.selections.values()) {
        if (selection.group.head === attempt.head)
          currentVectors.add(vectorKey(selection.group));
      }
      for (const vector of currentVectors) {
        if (!coveredVectors.has(vector)) {
          release();
          throw new RenderFault("style-revision-stale", "A stylesheet vector was retained after this revision was staged; prepare it again before publishing");
        }
      }
      const nextFor = (group) => attempt.staged.get(vectorKey(group));
      const shiftedSelections = [];
      const touched = new Set;
      for (const selection of state.selections.values()) {
        if (selection.group.head !== attempt.head)
          continue;
        const replacement = nextFor(selection.group);
        if (!replacement || replacement === selection.group)
          continue;
        replacement.selectedRoots.set(selection.root, state);
        changeActiveRefs(replacement, selection.refs, 1, true);
        const next = {
          root: selection.root,
          refs: new Map(selection.refs),
          group: replacement
        };
        shiftedSelections.push({ old: selection, next });
        state.selections.set(selection.root, next);
        touched.add(replacement);
      }
      const shiftedLeases = [];
      for (const lease of state.leases) {
        if (lease.role === "revision" || lease.group.head !== attempt.head)
          continue;
        const replacement = nextFor(lease.group);
        if (!replacement || replacement === lease.group)
          continue;
        replacement.retained++;
        lease.group.retained--;
        shiftedLeases.push({ lease, old: lease.group });
        lease.group.leases.delete(lease);
        replacement.leases.add(lease);
        lease.group = replacement;
        touched.add(replacement);
      }
      for (const { old } of shiftedSelections) {
        changeActiveRefs(old.group, old.refs, -1, true);
        old.group.selectedRoots.delete(old.root);
        touched.add(old.group);
      }
      for (const { old } of shiftedLeases)
        touched.add(old);
      state.plan = attempt.next;
      state.version++;
      attempt.published = true;
      for (const group of touched) {
        for (const { id } of group.styles) {
          const enabled = (group.activeRefs.get(id) ?? 0) > 0;
          if (group.enabled.get(id) !== enabled)
            setLinkEnabled(group, id, enabled);
        }
      }
      release();
      for (const { old } of shiftedSelections)
        maybeCollectGroup(old.group);
      for (const { old } of shiftedLeases)
        maybeCollectGroup(old);
    },
    release
  };
}
function removeRevisionAbortListener(attempt) {
  const listener = attempt.abortListener;
  if (!listener)
    return;
  attempt.signal?.removeEventListener("abort", listener);
  attempt.abortListener = undefined;
}

class StyleRuntime {
  state;
  constructor(plan) {
    this.state = {
      plan: normalizePlan(plan),
      version: 0,
      revisionAttemptId: 0,
      leases: new Set,
      owners: new Map,
      selections: new Map,
      releaseBoundRoots: new WeakSet,
      revisions: new Set,
      committed: (owner, ownerId) => this.committed(owner, ownerId),
      suspended: (owner, ownerId) => this.suspended(owner, ownerId),
      resumed: (owner, ownerId) => this.resumed(owner, ownerId),
      released: (owner, ownerId) => this.released(owner, ownerId)
    };
  }
  bindEntry(definition, entryId, documentCompositionId) {
    const state = this.state;
    if (!state.plan.entries.has(entryId))
      throw new RenderFault("style-entry-binding", `Unknown stylesheet entry ${entryId}`);
    if (documentCompositionId && !state.plan.compositions.has(documentCompositionId))
      throw new RenderFault("style-entry-binding", `Unknown Document composition ${documentCompositionId}`);
    const next = {
      runtime: this,
      entryId,
      ...documentCompositionId ? { documentCompositionId } : {}
    };
    const current = entryMountBindings.get(definition);
    if (current) {
      if (current.runtime === this && current.entryId === entryId && current.documentCompositionId === documentCompositionId)
        return;
      throw new RenderFault("style-entry-binding", "A compiled component is already bound to a different style runtime or entry");
    }
    entryMountBindings.set(definition, next);
  }
  preloadEntry(entryId, head) {
    const closure = this.state.plan.entries.get(entryId);
    if (!closure)
      return Promise.reject(new RenderFault("style-entry", `Unknown stylesheet entry ${entryId}`));
    return this.prepareReadyLease(head, closure, "preload");
  }
  prepareDirectTarget(entryId, head) {
    const closure = this.state.plan.entries.get(entryId);
    if (!closure)
      throw new RenderFault("style-entry", `Unknown stylesheet entry ${entryId}`);
    const group = groupFor(this.state, head, closure);
    const record = retainGroup(this.state, group, "direct");
    const settled = group.ready.then(() => {
      return;
    });
    settled.catch(() => {
      return;
    });
    return {
      ready: group.status === "ready" && group.links.every((link, index) => link.sheet !== null || group.styles[index]?.link?.disabled === true),
      settled,
      activate: (rootOwner) => {
        if (record.released)
          throw new RenderFault("style-lease", "A released stylesheet lease cannot activate");
        activateGroup(this.state, record.group, rootOwner);
      },
      release: () => releaseRecord(record)
    };
  }
  async prepareInstalledHead(compositionId, head, signal) {
    const composition = this.state.plan.compositions.get(compositionId);
    if (!composition)
      throw new RenderFault("style-composition", `Unknown stylesheet composition ${compositionId}`);
    const group = groupFor(this.state, head, composition.styles);
    const record = retainGroup(this.state, group, "composition");
    try {
      await waitWithSignal(group.ready, signal);
      if (signal?.aborted)
        throw signal.reason;
      if (!isCurrentHead(head))
        throw new RenderFault("style-composition-head", "The installed stylesheet head changed during preparation");
      return createLease(record);
    } catch (error) {
      releaseRecord(record);
      throw error;
    }
  }
  bindStyles(owner, ownerId) {
    owner.assertActive();
    const styles = this.state.plan.owners.get(ownerId);
    if (!styles)
      throw new RenderFault("style-owner", `Unknown stylesheet owner ${ownerId}`);
    const current = this.state.owners.get(owner);
    if (current) {
      if (current.ownerId === ownerId)
        return;
      throw new RenderFault("style-owner-binding", "An Owner is already bound to a different style definition");
    }
    const binding = {
      owner,
      ownerId,
      root: findRoot(owner),
      styles,
      active: false
    };
    owner.bindStyleLifecycle(this.state, ownerId);
    this.state.owners.set(owner, binding);
  }
  committed(owner, ownerId) {
    const binding = this.requireOwner(owner, ownerId);
    if (binding.active)
      return;
    binding.active = true;
    updateOwnerRefs(this.state, binding, 1);
  }
  suspended(owner, ownerId) {
    const binding = this.requireOwner(owner, ownerId);
    if (!binding.active)
      return;
    binding.active = false;
    updateOwnerRefs(this.state, binding, -1);
  }
  resumed(owner, ownerId) {
    const binding = this.requireOwner(owner, ownerId);
    if (binding.active)
      return;
    binding.active = true;
    updateOwnerRefs(this.state, binding, 1);
  }
  released(owner, ownerId) {
    const binding = this.requireOwner(owner, ownerId);
    if (binding.active) {
      binding.active = false;
      updateOwnerRefs(this.state, binding, -1);
    }
    this.state.owners.delete(owner);
  }
  async prepareRevision(nextPlan, head, signal) {
    const state = this.state;
    const next = normalizePlan(nextPlan);
    assertSameTopology(state.plan, next);
    if (signal?.aborted)
      throw signal.reason ?? new RenderFault("cancelled", "Stylesheet revision was aborted");
    for (const prior of state.revisions) {
      prior.cancel(new RenderFault("style-revision-superseded", "A newer stylesheet revision superseded this one"));
    }
    const id = ++state.revisionAttemptId;
    const staged = new Map;
    const stagedLeases = [];
    let attempt;
    let rejectCancelled;
    const cancelled = new Promise((_resolve, reject) => {
      rejectCancelled = reject;
    });
    cancelled.catch(() => {
      return;
    });
    const cancel = (error) => {
      if (!attempt.active)
        return;
      attempt.active = false;
      state.revisions.delete(attempt);
      removeRevisionAbortListener(attempt);
      for (const lease of stagedLeases)
        releaseRecord(lease);
      attempt.cancelReason = error;
      attempt.rejectCancelled(error);
    };
    const onAbort = () => cancel(signal?.reason ?? new RenderFault("cancelled", "Stylesheet revision was aborted"));
    attempt = {
      id,
      state,
      head,
      next,
      baseVersion: state.version,
      staged,
      stagedLeases,
      cancelled,
      rejectCancelled,
      ...signal ? { signal, abortListener: onAbort } : {},
      active: true,
      published: false,
      cancel,
      cancelReason: undefined
    };
    state.revisions.add(attempt);
    signal?.addEventListener("abort", onAbort, { once: true });
    const vectors = new Map;
    for (const lease of state.leases) {
      if (lease.role !== "revision" && lease.group.head === head) {
        vectors.set(JSON.stringify(lease.group.styles.map(({ id: styleId }) => styleId)), lease.group.styles.map(({ id: styleId }) => styleId));
      }
    }
    for (const selection of state.selections.values()) {
      if (selection.group.head === head) {
        vectors.set(JSON.stringify(selection.group.styles.map(({ id: styleId }) => styleId)), selection.group.styles.map(({ id: styleId }) => styleId));
      }
    }
    try {
      const waits = [];
      for (const [vectorKey, ids] of vectors) {
        const group = groupFor(state, head, ids, next);
        staged.set(vectorKey, group);
        stagedLeases.push(retainGroup(state, group, "revision"));
        waits.push(group.ready);
      }
      await Promise.race([
        waitWithSignal(Promise.all(waits).then(() => {
          return;
        }), signal),
        cancelled
      ]);
      if (!attempt.active)
        throw attempt.cancelReason;
      if (!isCurrentHead(head))
        throw new RenderFault("style-revision-head", "The stylesheet revision target head changed");
      return makeRevisionHandle(attempt);
    } catch (error) {
      cancel(error);
      throw error;
    }
  }
  async prepareReadyLease(head, styles, role) {
    const group = groupFor(this.state, head, styles);
    const record = retainGroup(this.state, group, role);
    try {
      await group.ready;
      if (record.released)
        throw new RenderFault("style-lease", "Stylesheet preparation was released before readiness");
      if (!isCurrentHead(head))
        throw new RenderFault("style-head-replaced", "The stylesheet head changed during preparation");
      return createLease(record);
    } catch (error) {
      releaseRecord(record);
      throw error;
    }
  }
  requireOwner(owner, ownerId) {
    const binding = this.state.owners.get(owner);
    if (!binding || binding.ownerId !== ownerId)
      throw new RenderFault("style-owner", "Owner style lifecycle does not match its registered definition");
    return binding;
  }
}
function createInternalStyleRuntime(plan) {
  return new StyleRuntime(plan);
}
function internalStyleBindingFor(definition) {
  return entryMountBindings.get(definition);
}
// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/structure.js
var itemMarker = Symbol("hesperia.component-item");
var nativeDefinitions = new WeakMap;
function componentItem(definition, props, slot, key) {
  return {
    [itemMarker]: true,
    definition,
    props,
    slot,
    key
  };
}
function canonicalKey(key) {
  if (typeof key === "string")
    return JSON.stringify(["string", key]);
  if (typeof key === "number" && Number.isFinite(key))
    return JSON.stringify(["number", key === 0 ? 0 : key]);
  throw new RenderFault("key-invalid", "Keys must be strings or finite numbers");
}
function prepareRegion(value) {
  const listed = value != null && value !== false && !(itemMarker in value);
  const items = value == null || value === false ? [] : listed ? Array.from(value) : [value];
  const ids = new Set;
  return items.map((item) => {
    if (!item || typeof item !== "object" || !(itemMarker in item)) {
      throw new RenderFault("key-missing", "Every rendered list item needs an explicit keyed occurrence");
    }
    const prepared = prepareComponent(item.definition, item.props);
    const key = item.key !== undefined ? item.key : new Map(prepared.entries).get("key");
    if (listed && key === undefined)
      throw new RenderFault("key-missing", "Every rendered list item needs an explicit key");
    const id = key === undefined ? "single" : canonicalKey(key);
    if (ids.has(id))
      throw new RenderFault("key-duplicate", "A candidate list contains duplicate keys");
    ids.add(id);
    return { id, prepared };
  });
}
function appendOutput(parent, output, owner) {
  if (output == null || typeof output === "boolean")
    return;
  if (Array.isArray(output)) {
    for (const child of output)
      appendOutput(parent, child, owner);
  } else if (typeof output === "number" || typeof output === "string") {
    const node = owner.context.document.createTextNode(String(output));
    owner.nodes.add(node);
    parent.appendChild(node);
  } else if (typeof output === "object" && "nodeType" in output) {
    parent.appendChild(output);
  } else {
    throw new RenderFault("render-value", "Component output must contain native nodes or primitive values");
  }
}
function instantiateEntry(owner, candidate) {
  const itemOwner = new Owner(owner.context, owner, `${owner.identity}/${candidate.id}`);
  const document = owner.context.document;
  const fragment = document.createDocumentFragment();
  const start = document.createComment("item");
  const end = document.createComment("/item");
  itemOwner.nodes.add(start);
  itemOwner.nodes.add(end);
  fragment.appendChild(start);
  try {
    const instance = Signal.subtle.untrack(() => instantiateComponent(itemOwner, candidate.prepared));
    fragment.appendChild(end);
    if (instance.output instanceof Promise) {
      const ready = instance.output.then((output) => {
        itemOwner.assertActive();
        const content = document.createDocumentFragment();
        appendOutput(content, output, itemOwner);
        end.parentNode?.insertBefore(content, end);
      });
      itemOwner.asyncBoundary.capture(itemOwner, ready);
    } else {
      const content = document.createDocumentFragment();
      appendOutput(content, instance.output, itemOwner);
      fragment.insertBefore(content, end);
    }
    return { id: candidate.id, start, end, instance };
  } catch (error) {
    disposeOwnerSyncPreservingFailure(itemOwner, error);
    throw error;
  }
}
function moveEntry(entry, parent, before) {
  if (entry.end.nextSibling === before && entry.start.parentNode === parent)
    return;
  let current = entry.start;
  const nodes = [];
  while (current) {
    nodes.push(current);
    if (current === entry.end)
      break;
    current = current.nextSibling;
  }
  for (const node of nodes)
    parent.insertBefore(node, before);
}
function region(parent, slot, read) {
  const owner = new Owner(parent.context, parent, `${parent.identity}/${slot}`);
  owner.executingBody = false;
  const document = parent.context.document;
  const fragment = document.createDocumentFragment();
  const start = document.createComment("region");
  const end = document.createComment("/region");
  owner.nodes.add(start);
  owner.nodes.add(end);
  fragment.append(start, end);
  let entries = [];
  owner.context.scheduler.render(owner, () => {
    const candidates = prepareRegion(read());
    Signal.subtle.untrack(() => owner.context.scheduler.reconcile(() => {
      const previous = new Map(entries.map((entry) => [entry.id, entry]));
      const next = [];
      const retained = new Set;
      for (const candidate of candidates) {
        const existing = previous.get(candidate.id);
        if (!existing || existing.instance.definition !== candidate.prepared.definition)
          continue;
        if (!canPublishComponent(existing.instance, candidate.prepared)) {
          owner.context.scheduler.requestRecreation(existing.instance.owner);
        } else
          retained.add(existing);
      }
      const cleanupErrors = [];
      for (const entry of entries) {
        if (retained.has(entry))
          continue;
        try {
          entry.instance.owner.disposeSync();
        } catch (error) {
          cleanupErrors.push(error);
        }
      }
      if (cleanupErrors.length)
        throw new AggregateError(cleanupErrors, "Structural cleanup failed");
      try {
        for (const candidate of candidates) {
          let entry = previous.get(candidate.id);
          previous.delete(candidate.id);
          if (entry && retained.has(entry)) {
            publishComponent(entry.instance, candidate.prepared);
          } else {
            entry = instantiateEntry(owner, candidate);
          }
          next.push(entry);
        }
      } catch (error) {
        for (const entry of next) {
          if (!retained.has(entry))
            entry.instance.owner.disposeSync(error);
        }
        entries = entries.filter((entry) => retained.has(entry));
        throw error;
      }
      const container = end.parentNode;
      let before = end;
      for (let index = next.length - 1;index >= 0; index--) {
        const entry = next[index];
        moveEntry(entry, container, before);
        before = entry.start;
      }
      entries = next;
      owner.children.splice(0, owner.children.length, ...next.map((entry) => entry.instance.owner));
      if (parent.state === "mounted") {
        owner.state = "mounted";
        for (const entry of next) {
          if (entry.instance.owner.state === "building")
            entry.instance.owner.commit();
        }
        owner.context.scheduler.requestEffects();
      }
    }));
  }, true);
  return fragment;
}
function component(parent, definition, props, slot) {
  return region(parent, slot ?? String(parent.children.length), () => componentItem(definition, props, slot ?? "component"));
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/dom.js
var HTML_NAMESPACE = "http://www.w3.org/1999/xhtml";
var scalarTextContentWriters = new WeakMap;
var EMBEDDED_DOCUMENT_TAGS = new Set(["iframe", "embed", "object"]);
var EVENT_OPTION_NAMES = new Set(["capture", "once", "passive"]);
function eventOptionsFault(message) {
  throw new RenderFault("event-options", message);
}
function copyEventOptions(value) {
  if (!isNonArrayObject(value))
    return eventOptionsFault("A native event listener pair requires a plain options object");
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && Object.getPrototypeOf(prototype) !== null)
    return eventOptionsFault("Native event listener options must be a plain object");
  const copied = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !EVENT_OPTION_NAMES.has(key))
      return eventOptionsFault(`Unsupported native event listener option ${String(key)}`);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "boolean")
      return eventOptionsFault(`Native event listener option ${key} must be a boolean value`);
    if (key === "capture")
      copied.capture = descriptor.value;
    else if (key === "once")
      copied.once = descriptor.value;
    else
      copied.passive = descriptor.value;
  }
  return Object.freeze(copied);
}
function normalizeEventRegistration(value) {
  let handler = value;
  let options = {};
  if (Array.isArray(value)) {
    if (value.length !== 2)
      return eventOptionsFault("A native event listener pair must contain a handler and options");
    const handlerProperty = Object.getOwnPropertyDescriptor(value, "0");
    const optionsProperty = Object.getOwnPropertyDescriptor(value, "1");
    if (!handlerProperty || !("value" in handlerProperty) || !optionsProperty || !("value" in optionsProperty))
      return eventOptionsFault("A native event listener pair must contain ordinary tuple values");
    handler = handlerProperty.value;
    options = copyEventOptions(optionsProperty.value);
  }
  if (typeof handler !== "function")
    return eventOptionsFault("A native event listener must be a function or a handler/options pair");
  return { handler, options };
}
function currentEventHandler(value) {
  if (value === undefined || value === null)
    return;
  let handler = value;
  if (Array.isArray(value)) {
    if (value.length !== 2)
      return eventOptionsFault("A native event listener pair must contain a handler and options");
    const handlerProperty = Object.getOwnPropertyDescriptor(value, "0");
    if (!handlerProperty || !("value" in handlerProperty))
      return eventOptionsFault("A native event listener pair must contain ordinary tuple values");
    handler = handlerProperty.value;
  }
  if (typeof handler !== "function")
    return eventOptionsFault("A native event listener must be a function or a handler/options pair");
  return handler;
}
function attachNativeEventListener(owner, node, eventName, initialValue, readCurrent) {
  const initial = initialValue === undefined || initialValue === null ? undefined : normalizeEventRegistration(initialValue);
  if (!initial && !readCurrent)
    return;
  const handler = (event) => {
    if (owner.state !== "mounted")
      return;
    try {
      const currentHandler = readCurrent ? currentEventHandler(readCurrent()) : initial?.handler;
      if (currentHandler)
        Reflect.apply(currentHandler, node, [event]);
    } catch (error) {
      reportFault(owner, error);
    }
  };
  node.addEventListener(eventName, handler, initial?.options);
  owner.onRelease(() => node.removeEventListener(eventName, handler, initial?.options.capture ?? false));
}
function text(owner, read) {
  const node = owner.context.document.createTextNode("");
  owner.nodes.add(node);
  owner.context.scheduler.render(owner, () => {
    const value = read();
    if (isNonNullObject(value)) {
      throw new RenderFault("render-value", "Read reactive values explicitly; objects are not text children");
    }
    node.data = value === null || value === undefined || typeof value === "boolean" ? "" : String(value);
  });
  return node;
}
function child(owner, read) {
  const document = owner.context.document;
  const fragment = document.createDocumentFragment();
  const start = document.createComment("hesperia");
  const end = document.createComment("/hesperia");
  owner.nodes.add(start);
  owner.nodes.add(end);
  fragment.append(start, end);
  let installed = [];
  const fragments = new WeakMap;
  const nodesOf = (part) => {
    const range = part.range;
    if (range && range[0].parentNode) {
      const nodes = [];
      let node = range[0];
      while (node) {
        nodes.push(node);
        if (node === range[1])
          break;
        node = node.nextSibling;
      }
      part.nodes = nodes;
    }
    return part.nodes;
  };
  owner.context.scheduler.render(owner, () => {
    const values = [];
    const arrays = new Set;
    const collect = (value) => {
      if (value == null || typeof value === "boolean")
        return;
      if (Array.isArray(value) && !arrays.has(value)) {
        arrays.add(value);
        for (const nested of value)
          collect(nested);
        arrays.delete(value);
      } else if (typeof value === "object" && "nodeType" in value)
        values.push(value);
      else if (typeof value === "number" || typeof value === "string")
        values.push(value);
      else
        throw new RenderFault("render-value", "A child expression must yield native nodes, primitive values, or arrays of them");
    };
    collect(read());
    const previousParts = installed.map((part) => ({ part, nodes: nodesOf(part) }));
    const next = values.map((value, index) => {
      if (typeof value !== "object") {
        const previous = installed[index];
        const scalar = previous && typeof previous.value !== "object" ? previous.nodes[0] : document.createTextNode("");
        scalar.data = String(value);
        return { value, nodes: [scalar] };
      }
      if (value.nodeType !== 11)
        return { value, nodes: [value] };
      const known = fragments.get(value);
      if (known)
        return known;
      const first = document.createComment("children");
      const last = document.createComment("/children");
      value.insertBefore(first, value.firstChild);
      value.appendChild(last);
      const part = { value, nodes: [...value.childNodes], range: [first, last] };
      fragments.set(value, part);
      return part;
    });
    const nextNodes = next.flatMap(nodesOf);
    const retained = new Set(nextNodes);
    for (const { part, nodes } of previousParts) {
      if (part.range && typeof part.value === "object" && nodes.every((node) => !retained.has(node))) {
        for (const node of nodes)
          part.value.appendChild(node);
      } else {
        for (const node of nodes)
          if (!retained.has(node))
            node.parentNode?.removeChild(node);
      }
    }
    let cursor = start.nextSibling;
    for (const node of nextNodes) {
      if (cursor === node)
        cursor = cursor.nextSibling;
      else
        end.parentNode?.insertBefore(node, cursor ?? end);
    }
    installed = next;
  }, true);
  owner.onRelease(() => {
    for (const node of installed.flatMap(nodesOf))
      node.parentNode?.removeChild(node);
  });
  return fragment;
}
function attribute(owner, node, name, read) {
  if (!usesOwnedSourceAttribute(node, name)) {
    owner.context.scheduler.render(owner, () => setAttribute(node, name, read()));
    return;
  }
  const document = owner.context.document;
  let ownedURLs = new Map;
  const release = (entry) => entry.release();
  owner.context.scheduler.render(owner, () => {
    const nextURLs = new Map;
    const created = [];
    const objectURL = (blob) => {
      const entry = nextURLs.get(blob) ?? ownedURLs.get(blob) ?? createOwnedObjectURL(document, blob);
      if (!nextURLs.has(blob) && !ownedURLs.has(blob))
        created.push(entry);
      nextURLs.set(blob, entry);
      return entry.url;
    };
    let value = read();
    try {
      if (name === "src" && isBlob(document, value)) {
        if (node.localName === "script")
          throw new RenderFault("blob-source", "A Blob source cannot be assigned to an executable element");
        value = objectURL(value);
      } else if (name === "poster" && node.localName === "video" && isBlob(document, value)) {
        value = objectURL(value);
      } else if (name === "srcset" && Array.isArray(value)) {
        value = value.map((candidate) => {
          if (!Array.isArray(candidate) || candidate.length !== 2) {
            throw new RenderFault("srcset-value", "Each structured srcset candidate must be a [source, descriptor] pair");
          }
          const source = candidate[0];
          const descriptor = candidate[1];
          if (typeof descriptor !== "string") {
            throw new RenderFault("srcset-value", "A srcset descriptor must be a string");
          }
          if (isBlob(document, source))
            return `${objectURL(source)} ${descriptor}`;
          if (typeof source === "string")
            return `${source} ${descriptor}`;
          throw new RenderFault("srcset-value", "A srcset source must be a Blob or URL string");
        }).join(", ");
      }
      setAttribute(node, name, value);
    } catch (error) {
      for (const entry of created) {
        try {
          release(entry);
        } catch {}
      }
      throw error;
    }
    const previousURLs = ownedURLs;
    ownedURLs = nextURLs;
    for (const [blob, entry] of previousURLs) {
      if (!nextURLs.has(blob))
        release(entry);
    }
  });
  owner.onRelease(() => {
    for (const entry of ownedURLs.values())
      release(entry);
    ownedURLs.clear();
  });
}
function usesOwnedSourceAttribute(node, name) {
  return node.namespaceURI === HTML_NAMESPACE && (name === "src" || name === "srcset" || name === "poster" && node.localName === "video");
}
function isBlob(document, value) {
  if (typeof value !== "object" || value === null)
    return false;
  const BlobConstructor = document.defaultView?.Blob;
  if (typeof BlobConstructor === "function" && value instanceof BlobConstructor)
    return true;
  const knownConstructors = [
    BlobConstructor,
    typeof globalThis.Blob === "function" ? globalThis.Blob : undefined
  ];
  for (const constructor of knownConstructors) {
    if (typeof constructor !== "function")
      continue;
    const size = Object.getOwnPropertyDescriptor(constructor.prototype, "size")?.get;
    if (!size)
      continue;
    try {
      size.call(value);
      return true;
    } catch {}
  }
  return false;
}
function createOwnedObjectURL(document, blob) {
  const url = document.defaultView?.URL;
  if (!url || typeof url.createObjectURL !== "function" || typeof url.revokeObjectURL !== "function")
    throw new RenderFault("blob-url", "This document cannot create and release Blob object URLs");
  const value = url.createObjectURL(blob);
  return { url: value, release: () => url.revokeObjectURL(value) };
}
function needsOwnedSourceAttribute(node, name, value) {
  if (node.namespaceURI !== HTML_NAMESPACE)
    return false;
  if (name === "src" && isBlob(node.ownerDocument, value))
    return true;
  if (name === "poster" && node.localName === "video" && isBlob(node.ownerDocument, value))
    return true;
  return name === "srcset" && Array.isArray(value);
}
function setAttribute(node, name, value) {
  const html = node.namespaceURI === HTML_NAMESPACE;
  if (name === "className")
    name = "class";
  else if (html && name === "htmlFor" && (node.localName === "label" || node.localName === "output"))
    name = "for";
  if (name === "textContent") {
    node.textContent = value;
    scalarTextContentWriters.get(node)?.();
    return;
  }
  const attributeName = html ? name.toLowerCase() : name;
  if (attributeName.startsWith("aria-")) {
    if (value === null || value === undefined)
      node.removeAttribute(attributeName);
    else
      node.setAttribute(attributeName, String(value));
    return;
  }
  if (name === "value" || name === "checked" || name === "selected" || name === "muted") {
    Reflect.set(node, name, value ?? (name === "value" ? "" : false));
    return;
  }
  if (value === null || value === undefined || value === false)
    node.removeAttribute(name);
  else
    node.setAttribute(name, value === true ? "" : String(value));
}
function element(owner, tag, props = {}, children = [], namespace) {
  owner.assertActive();
  if (EMBEDDED_DOCUMENT_TAGS.has(tag.toLowerCase()))
    throw new RenderFault("embed-required", "Use Hesperia's official Embed component from hesperia/embed instead of creating embedded-document elements directly");
  const node = namespace !== undefined ? owner.context.document.createElementNS(namespace, tag) : owner.context.document.createElement(tag);
  owner.nodes.add(node);
  for (const [name, value] of Object.entries(props)) {
    if (name === "key")
      continue;
    if (name === "bind") {
      if (value !== undefined)
        attachElementBinding(value, owner, node);
    } else if (name.startsWith("on:")) {
      if (value === undefined || value === null)
        continue;
      const event = name.slice(3);
      if (isDynamic(value))
        attachNativeEventListener(owner, node, event, value.read(), value.read);
      else
        attachNativeEventListener(owner, node, event, value);
    } else if (isDynamic(value))
      attribute(owner, node, name, value.read);
    else if (needsOwnedSourceAttribute(node, name, value))
      attribute(owner, node, name, () => value);
    else
      setAttribute(node, name, value);
  }
  for (const child of children)
    append(node, child, owner.context.document);
  return node;
}
function append(parent, value, document, owner) {
  if (value == null || typeof value === "boolean")
    return;
  if (Array.isArray(value)) {
    for (const child of value)
      append(parent, child, document, owner);
  } else if (typeof value === "string" || typeof value === "number") {
    const node = document.createTextNode(String(value));
    owner?.nodes.add(node);
    parent.appendChild(node);
  } else if (typeof value === "object" && "nodeType" in value) {
    parent.appendChild(value);
  } else {
    throw new RenderFault("render-value", "Only native nodes and primitive child values can be rendered");
  }
}
function createRuntimeRoot(container, options = {}) {
  const document = container.nodeType === 9 ? container : container.ownerDocument;
  const context = {
    document,
    container,
    onError: options.onError ?? ((error) => {
      throw error;
    }),
    warn: options.development ?? false ? (message) => {
      console.warn(message);
      options.warn?.(message);
      const window = document.defaultView;
      if (window)
        window.dispatchEvent(new window.CustomEvent("hesperia:warning", { detail: message }));
    } : () => {
      return;
    },
    nextGeneration: 0
  };
  const owner = new Owner(context, null, "root");
  context.scheduler = new Scheduler(owner);
  return { context, owner };
}
function prepareTree(owner, render) {
  owner.assertActive();
  if (owner.state !== "building")
    throw new RenderFault("render-state", "Prepared trees require a fresh building owner");
  const fragment = owner.context.document.createDocumentFragment();
  let installed = false;
  try {
    append(fragment, render(), owner.context.document, owner);
  } catch (error) {
    disposeOwnerSyncPreservingFailure(owner, error);
    throw error;
  }
  return {
    owner,
    fragment,
    install(target) {
      if (installed)
        throw new RenderFault("render-state", "Prepared tree is already installed");
      owner.assertActive();
      try {
        if (target.nodeType === 9) {
          const document = target;
          const html = fragment.firstChild;
          if (fragment.childNodes.length !== 1 || html?.nodeType !== 1 || html.localName !== "html" || html.namespaceURI !== "http://www.w3.org/1999/xhtml")
            throw new RenderFault("document-shell", "A document shell must render exactly one native HTML root");
          if (document.documentElement)
            document.replaceChild(html, document.documentElement);
          else
            document.appendChild(html);
        } else
          target.appendChild(fragment);
        installed = true;
        owner.commit();
        owner.context.scheduler.requestEffects();
      } catch (error) {
        disposeOwnerSyncPreservingFailure(owner, error);
        throw error;
      }
    },
    dispose(reason) {
      owner.disposeSync(reason);
    }
  };
}
function documentShell(fragment) {
  const html = fragment.firstChild;
  if (fragment.childNodes.length !== 1 || html?.nodeType !== 1 || html.localName !== "html" || html.namespaceURI !== HTML_NAMESPACE)
    throw new RenderFault("document-shell", "A document shell must render exactly one native HTML root");
  const root = html;
  const heads = Array.from(root.children).filter((child) => child.localName === "head");
  const bodies = Array.from(root.children).filter((child) => child.localName === "body");
  if (heads.length !== 1 || bodies.length !== 1 || heads[0].namespaceURI !== HTML_NAMESPACE || bodies[0].namespaceURI !== HTML_NAMESPACE)
    throw new RenderFault("document-shell", "A Document mount requires one native head and body");
  const body = bodies[0];
  return { html: root, head: heads[0], body, bodyBefore: body.nextSibling };
}
function installHiddenDocument(document, shell) {
  const hadStyleAttribute = shell.body.hasAttribute("style");
  const oldDisplay = shell.body.style.getPropertyValue("display");
  const oldPriority = shell.body.style.getPropertyPriority("display");
  shell.body.style.setProperty("display", "none", "important");
  shell.html.removeChild(shell.body);
  if (document.documentElement)
    document.replaceChild(shell.html, document.documentElement);
  else
    document.appendChild(shell.html);
  shell.html.insertBefore(shell.body, shell.bodyBefore?.parentNode === shell.html ? shell.bodyBefore : null);
  return () => {
    if (oldDisplay || oldPriority)
      shell.body.style.setProperty("display", oldDisplay, oldPriority);
    else
      shell.body.style.removeProperty("display");
    if (!hadStyleAttribute && shell.body.style.length === 0)
      shell.body.removeAttribute("style");
  };
}
function reportStylesheetFault(owner, error) {
  try {
    reportFault(owner, error);
  } catch {}
}
function pendingStartup() {
  let resolve;
  let reject;
  const promise = new Promise((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  promise.catch(() => {
    return;
  });
  return { promise, resolve, reject };
}
function observeHead(document, changed) {
  const Observer = document.defaultView?.MutationObserver;
  if (!Observer)
    return;
  const observer = new Observer(changed);
  observer.observe(document, { childList: true, subtree: true });
  return observer;
}
function startDirectStyles(owner, runtime, entryId, reveal, initialHead, initial) {
  const document = owner.context.document;
  const startup = pendingStartup();
  let currentHead = initialHead;
  let current = initial;
  let complete = false;
  let disposed = false;
  let attemptId = 0;
  let observer;
  const fail = (error) => {
    if (complete || disposed)
      return;
    complete = true;
    observer?.disconnect();
    current?.release();
    current = undefined;
    reportStylesheetFault(owner, error);
    startup.reject(error);
  };
  const watch = (attempt, head, id) => {
    attempt.settled.then(() => {
      if (disposed || complete || attempt !== current || id !== attemptId)
        return;
      if (document.head !== head) {
        restart();
        return;
      }
      try {
        attempt.activate(owner);
        reveal();
        owner.commit();
        owner.context.scheduler.requestEffects();
        complete = true;
        observer?.disconnect();
        startup.resolve();
      } catch (error) {
        fail(error);
      }
    }, (error) => {
      if (disposed || complete || attempt !== current || id !== attemptId)
        return;
      if (document.head !== head) {
        restart();
        return;
      }
      fail(error);
    });
  };
  const restart = () => {
    if (disposed || complete)
      return;
    const nextHead = document.head;
    if (!nextHead || nextHead === currentHead)
      return;
    const previous = current;
    try {
      currentHead = nextHead;
      current = undefined;
      previous?.release();
      const next = runtime.prepareDirectTarget(entryId, nextHead);
      current = next;
      const id = ++attemptId;
      watch(next, nextHead, id);
    } catch (error) {
      fail(error);
    }
  };
  observer = observeHead(document, () => {
    if (document.head !== currentHead)
      restart();
  });
  owner.onRelease(() => {
    disposed = true;
    attemptId++;
    observer?.disconnect();
    current?.release();
    current = undefined;
    if (!complete)
      startup.resolve();
  });
  watch(initial, initialHead, ++attemptId);
  return startup.promise;
}
function startDocumentStyles(owner, runtime, compositionId, restoreBody) {
  const document = owner.context.document;
  const startup = pendingStartup();
  let currentHead = null;
  let currentLease;
  let controller;
  let attemptId = 0;
  let complete = false;
  let disposed = false;
  let observer;
  const fail = (error) => {
    if (complete || disposed)
      return;
    complete = true;
    attemptId++;
    controller?.abort(error);
    observer?.disconnect();
    currentLease?.release();
    currentLease = undefined;
    reportStylesheetFault(owner, error);
    startup.reject(error);
  };
  const begin = (head) => {
    const id = ++attemptId;
    const nextController = new AbortController;
    controller = nextController;
    currentHead = head;
    runtime.prepareInstalledHead(compositionId, head, nextController.signal).then((lease) => {
      if (disposed || complete || id !== attemptId) {
        lease.release();
        return;
      }
      if (document.head !== head) {
        lease.release();
        restart();
        return;
      }
      currentLease = lease;
      try {
        lease.activate(owner);
        restoreBody();
        owner.commit();
        owner.context.scheduler.requestEffects();
        complete = true;
        observer?.disconnect();
        startup.resolve();
      } catch (error) {
        fail(error);
      }
    }, (error) => {
      if (disposed || complete || id !== attemptId)
        return;
      if (document.head !== head) {
        restart();
        return;
      }
      fail(error);
    });
  };
  const restart = () => {
    if (disposed || complete)
      return;
    const nextHead = document.head;
    if (nextHead === currentHead)
      return;
    const previousController = controller;
    const previousLease = currentLease;
    controller = undefined;
    currentLease = undefined;
    previousController?.abort(new RenderFault("style-composition-superseded", "The installed stylesheet head changed"));
    previousLease?.release();
    currentHead = nextHead;
    if (nextHead)
      begin(nextHead);
  };
  observer = observeHead(document, restart);
  owner.onRelease(() => {
    disposed = true;
    attemptId++;
    controller?.abort(owner.signal.reason);
    observer?.disconnect();
    currentLease?.release();
    currentLease = undefined;
    if (!complete)
      startup.resolve();
  });
  const initialHead = document.head;
  if (!initialHead) {
    fail(new RenderFault("style-document-head", "The installed Document shell has no head"));
    return startup.promise;
  }
  begin(initialHead);
  return startup.promise;
}
function installStyledDocument(prepared, document, runtime, selection) {
  const shell = documentShell(prepared.fragment);
  const restoreBody = installHiddenDocument(document, shell);
  if ("compositionId" in selection)
    return startDocumentStyles(prepared.owner, runtime, selection.compositionId, restoreBody);
  const preparation = runtime.prepareDirectTarget(selection.entryId, shell.head);
  return startDirectStyles(prepared.owner, runtime, selection.entryId, restoreBody, shell.head, preparation);
}
// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/data/protocol.js
var registrations = new WeakMap;
var freshQueries = new WeakMap;
function registerModuleImport(value) {
  registrations.set(value, { kind: "import" });
  return value;
}
function markFrameworkQueryFresh(owner, identity) {
  const queries = freshQueries.get(owner) ?? new WeakSet;
  queries.add(identity);
  freshQueries.set(owner, queries);
}
// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/data/api.js
var adaptedApis = new WeakMap;
var adaptedApiGraphs = new WeakMap;
var ownerCaches = new WeakMap;
var adaptedNamespaces = new WeakMap;
// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/generated-assets.js
function ownRecord(value, fields) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    return;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== fields.length || keys.some((key) => typeof key !== "string" || !fields.includes(key)))
    return;
  const snapshot = Object.create(null);
  for (const field of fields) {
    const property = Object.getOwnPropertyDescriptor(value, field);
    if (!property || !property.enumerable || !Object.prototype.hasOwnProperty.call(property, "value"))
      return;
    snapshot[field] = property.value;
  }
  return snapshot;
}
function readRoot(value) {
  const path = ownRecord(value, ["kind", "pathname"]);
  if (path) {
    if (path.kind !== "path" || typeof path.pathname !== "string" || !path.pathname.startsWith("/") || path.pathname.startsWith("//") || !path.pathname.endsWith("/"))
      return;
    const url = new URL(path.pathname, "https://hesperia.invalid");
    if (url.origin !== "https://hesperia.invalid" || url.pathname !== path.pathname || url.search || url.hash)
      return;
    return Object.freeze({ kind: "path", pathname: path.pathname });
  }
  const absolute = ownRecord(value, ["kind", "href"]);
  if (absolute?.kind !== "url" || typeof absolute.href !== "string")
    return;
  const url = new URL(absolute.href);
  if (url.protocol !== "http:" && url.protocol !== "https:" || url.href !== absolute.href || !url.pathname.endsWith("/") || url.username || url.password || absolute.href.includes("?") || absolute.href.includes("#"))
    return;
  return Object.freeze({ kind: "url", href: absolute.href });
}
function readResolvedGeneratedAssets(value) {
  try {
    const record = ownRecord(value, ["root", "moduleCredentials", "credentials"]);
    if (!record)
      return;
    const root = readRoot(record.root);
    if (!root)
      return;
    if (record.moduleCredentials === "anonymous" && record.credentials === "same-origin")
      return Object.freeze({ root, moduleCredentials: "anonymous", credentials: "same-origin" });
    if (record.moduleCredentials === "use-credentials" && record.credentials === "include")
      return Object.freeze({ root, moduleCredentials: "use-credentials", credentials: "include" });
    return;
  } catch {
    return;
  }
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/application.js
function resolveAppConfiguration(value) {
  if (!isNonArrayObject(value))
    throw new TypeError("app.config.ts must default-export a configuration object");
  for (const key of Object.keys(value)) {
    if (key !== "pageCacheSize")
      throw new TypeError(`Unknown application setting: ${key}`);
  }
  const supplied = value.pageCacheSize;
  const size = supplied === undefined ? 5 : supplied;
  if (!Number.isSafeInteger(size) || size < 0)
    throw new TypeError("pageCacheSize must be a nonnegative safe integer");
  return Object.freeze({ pageCacheSize: size });
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/history.js
var windows = new WeakMap;
var historyStateGetters = new WeakMap;
var projectedHistory = new WeakSet;
var projectedPopStatePrototypes = new WeakSet;
var projectedPopStateWindows = new WeakSet;
function readEnvelope(value, url, origin, requireCurrentUrl = true) {
  if (!isNonNullObject(value))
    return;
  if (!Object.prototype.hasOwnProperty.call(value, "__hesperiaHistory") || !Object.prototype.hasOwnProperty.call(value, "state") || Object.getOwnPropertyNames(value).length !== 2)
    return;
  const metadata = value.__hesperiaHistory;
  if (!isNonNullObject(metadata))
    return;
  if (Object.getOwnPropertyNames(metadata).length !== 7)
    return;
  const version = metadata.version;
  const trackerId = metadata.trackerId;
  const id = metadata.id;
  const position = metadata.position;
  const entryOrigin = metadata.origin;
  const entryUrl = metadata.url;
  if (version !== 2 || typeof trackerId !== "string" || !/^hesperia-history-v2:[a-f0-9]{32}$/.test(trackerId) || typeof id !== "number" || !Number.isSafeInteger(id) || typeof position !== "number" || !Number.isSafeInteger(position) || position < 0 || entryOrigin !== origin || typeof entryUrl !== "string")
    return;
  try {
    const normalizedUrl = new URL(entryUrl).href;
    if (new URL(entryUrl).origin !== origin || requireCurrentUrl && normalizedUrl !== url)
      return;
  } catch {
    return;
  }
  return {
    trackerId,
    id,
    position,
    url,
    state: value.state,
    navigationState: metadata.navigationState
  };
}
function envelope(entry, origin, baseUrl) {
  let url = entry.url;
  try {
    url = new URL(entry.url, baseUrl).href;
  } catch {}
  return {
    state: entry.state,
    __hesperiaHistory: {
      version: 2,
      trackerId: entry.trackerId,
      id: entry.id,
      position: entry.position,
      origin,
      url,
      navigationState: entry.navigationState
    }
  };
}
function nativeGetter(target, property) {
  let prototype = Object.getPrototypeOf(target);
  while (prototype) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, property);
    if (descriptor?.get)
      return descriptor.get;
    prototype = Object.getPrototypeOf(prototype);
  }
  return;
}
function tokenFor(window) {
  const bytes = new Uint8Array(16);
  try {
    window.crypto.getRandomValues(bytes);
  } catch {
    for (let index = 0;index < bytes.length; index++)
      bytes[index] = Math.floor(Math.random() * 256);
  }
  return `hesperia-history-v2:${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
function projectState(value, origin, url) {
  if (!isNonNullObject(value))
    return value;
  const candidate = value;
  const metadata = candidate.__hesperiaHistory;
  if (!isNonNullObject(metadata) || typeof metadata.origin !== "string")
    return value;
  const entry = readEnvelope(value, url, origin);
  return entry ? entry.state : value;
}
function installStateProjection(window) {
  const history = window.history;
  let getNativeState = historyStateGetters.get(history);
  if (!getNativeState) {
    getNativeState = nativeGetter(history, "state");
    if (!getNativeState)
      throw new RenderFault("history-state-unavailable", "History.state has no native getter");
    historyStateGetters.set(history, getNativeState);
  }
  if (!projectedHistory.has(history)) {
    Object.defineProperty(history, "state", {
      configurable: true,
      enumerable: false,
      get() {
        const value = Reflect.apply(getNativeState, history, []);
        return projectState(value, window.location.origin, window.location.href);
      }
    });
    projectedHistory.add(history);
  }
  if (!projectedPopStateWindows.has(window)) {
    const constructor = window.PopStateEvent;
    const prototype = constructor?.prototype;
    const descriptor = prototype ? Object.getOwnPropertyDescriptor(prototype, "state") : undefined;
    if (prototype && descriptor?.get && descriptor.configurable && !projectedPopStatePrototypes.has(prototype)) {
      const getNativeEventState = descriptor.get;
      Object.defineProperty(prototype, "state", {
        ...descriptor,
        get() {
          return projectState(Reflect.apply(getNativeEventState, this, []), window.location.origin, window.location.href);
        }
      });
      projectedPopStatePrototypes.add(prototype);
    }
    window.addEventListener("popstate", (event) => {
      const value = event.state;
      const eventWindow = event.currentTarget ?? window;
      const projected = projectState(value, eventWindow.location.origin, eventWindow.location.href);
      if (projected === value)
        return;
      try {
        Object.defineProperty(event, "state", {
          configurable: true,
          enumerable: true,
          writable: true,
          value: projected
        });
      } catch {}
    }, true);
    projectedPopStateWindows.add(window);
  }
  return () => Reflect.apply(getNativeState, history, []);
}
function installHistoryTracking(window) {
  installStateProjection(window);
  let record = windows.get(window);
  if (!record) {
    record = {};
    windows.set(window, record);
  }
  const tracker = record.tracker ?? new SharedHistoryTracker(window, record);
  record.tracker = tracker;
  return tracker.lease();
}

class SharedHistoryTracker {
  #window;
  #history;
  #record;
  #trackerId;
  #getNativeState;
  #pushState;
  #replaceState;
  #pushWrapper;
  #replaceWrapper;
  #pushDescriptor;
  #replaceDescriptor;
  #leases = 0;
  #nextEntryId = 0;
  #nativeWriteObservers = new Set;
  constructor(window, record) {
    this.#window = window;
    this.#history = window.history;
    this.#record = record;
    this.#getNativeState = installStateProjection(window);
    this.#pushState = this.#history.pushState;
    this.#replaceState = this.#history.replaceState;
    this.#pushDescriptor = Object.getOwnPropertyDescriptor(this.#history, "pushState");
    this.#replaceDescriptor = Object.getOwnPropertyDescriptor(this.#history, "replaceState");
    const physicalState = this.#getNativeState();
    const initial = readEnvelope(physicalState, this.#window.location.href, this.#window.location.origin);
    this.#trackerId = initial?.trackerId ?? tokenFor(this.#window);
    if (initial) {
      this.#nextEntryId = initial.id;
    } else {
      const baseline = {
        trackerId: this.#trackerId,
        id: 1,
        position: 0,
        url: this.#window.location.href,
        state: physicalState,
        navigationState: undefined
      };
      Reflect.apply(this.#replaceState, this.#history, [
        envelope(baseline, this.#window.location.origin, this.#window.location.href),
        "",
        this.#window.location.href
      ]);
      this.#nextEntryId = 1;
    }
    const writeNative = (history, disposition, args) => {
      if (history !== this.#history) {
        Reflect.apply(disposition === "push" ? this.#pushState : this.#replaceState, history, args);
        return;
      }
      const nativeArgs = [...args];
      if (nativeArgs.length > 1)
        nativeArgs[1] = `${nativeArgs[1]}`;
      let url = () => this.#window.location.href;
      if (nativeArgs.length > 2 && nativeArgs[2] !== undefined && nativeArgs[2] !== null) {
        const urlArgument = `${nativeArgs[2]}`;
        nativeArgs[2] = urlArgument;
        let resolvedUrl;
        url = () => {
          if (resolvedUrl !== undefined)
            return resolvedUrl;
          const baseUrl = this.#window.location.href;
          try {
            resolvedUrl = urlArgument === "" ? this.#window.document.URL : new URL(urlArgument, this.#window.document.baseURI).href;
          } catch {
            resolvedUrl = baseUrl;
          }
          return resolvedUrl;
        };
      }
      let wrapped;
      if (nativeArgs.length > 0) {
        wrapped = this.#lazyEnvelope(args[0], disposition, url);
        nativeArgs[0] = wrapped;
      }
      Reflect.apply(disposition === "push" ? this.#pushState : this.#replaceState, history, nativeArgs);
      if (wrapped) {
        const writtenUrl = wrapped.__hesperiaHistory.url;
        this.#accept(writtenUrl);
        this.#notifyNativeWrite(disposition, writtenUrl);
      }
    };
    this.#pushWrapper = function(...args) {
      return writeNative(this, "push", args);
    };
    this.#replaceWrapper = function(...args) {
      return writeNative(this, "replace", args);
    };
    Object.defineProperty(this.#history, "pushState", {
      configurable: true,
      enumerable: this.#pushDescriptor?.enumerable ?? false,
      writable: true,
      value: this.#pushWrapper
    });
    Object.defineProperty(this.#history, "replaceState", {
      configurable: true,
      enumerable: this.#replaceDescriptor?.enumerable ?? false,
      writable: true,
      value: this.#replaceWrapper
    });
  }
  lease() {
    this.#leases++;
    let released = false;
    return {
      read: (url, state) => this.read(url, state),
      create: (url, state, disposition) => this.create(url, state, disposition),
      apply: (entry, disposition) => this.apply(entry, disposition),
      updateNavigationState: (state) => this.updateNavigationState(state),
      observeNativeWrites: (observer) => this.observeNativeWrites(observer),
      release: () => {
        if (released)
          return;
        released = true;
        this.release();
      }
    };
  }
  read(url = this.#window.location.href, state = this.#getNativeState()) {
    return this.#read(url, state);
  }
  observeNativeWrites(observer) {
    this.#nativeWriteObservers.add(observer);
    return () => this.#nativeWriteObservers.delete(observer);
  }
  create(url, state, disposition) {
    const current = this.#read();
    if (disposition === "none")
      return current ? { ...current, url } : undefined;
    return this.#candidate(current, url, state, disposition);
  }
  apply(entry, disposition) {
    const current = this.#read();
    if (disposition === "none")
      return current ? { ...current, url: entry.url } : entry;
    const actual = this.#candidate(current, entry.url, entry.state, disposition);
    const wrapped = this.#lazyEnvelope(entry.state, disposition, actual.url);
    Reflect.apply(disposition === "push" ? this.#pushState : this.#replaceState, this.#history, [
      wrapped,
      "",
      actual.url
    ]);
    this.#accept(wrapped.__hesperiaHistory.url);
    return this.#read(actual.url) ?? actual;
  }
  updateNavigationState(state) {
    const current = this.#read();
    if (!current)
      return;
    const updated = { ...current, navigationState: state };
    Reflect.apply(this.#replaceState, this.#history, [
      envelope(updated, this.#window.location.origin, this.#window.location.href),
      "",
      this.#window.location.href
    ]);
    this.#accept(this.#window.location.href);
    return this.#read();
  }
  release() {
    if (this.#leases === 0)
      return;
    this.#leases--;
    if (this.#leases !== 0)
      return;
    if (this.#record.tracker === this)
      this.#record.tracker = undefined;
    this.#nativeWriteObservers.clear();
    if (this.#history.pushState === this.#pushWrapper)
      restore(this.#history, "pushState", this.#pushDescriptor);
    if (this.#history.replaceState === this.#replaceWrapper)
      restore(this.#history, "replaceState", this.#replaceDescriptor);
  }
  #read(url = this.#window.location.href, physicalState = this.#getNativeState()) {
    return readEnvelope(physicalState, url, this.#window.location.origin);
  }
  #candidate(current, url, state, disposition) {
    const position = disposition === "replace" ? current?.position ?? 0 : (current?.position ?? -1) + 1;
    const id = disposition === "replace" && current ? current.id : Math.max(this.#nextEntryId, current?.id ?? 0) + 1;
    return {
      trackerId: disposition === "replace" && current ? current.trackerId : this.#trackerId,
      id,
      position,
      url,
      state,
      navigationState: undefined
    };
  }
  #accept(expectedUrl) {
    const currentUrl = this.#window.location.href;
    const physical = this.#getNativeState();
    let actual = readEnvelope(physical, currentUrl, this.#window.location.origin, false);
    if (!actual)
      return;
    if (isNonNullObject(physical) && isNonNullObject(physical.__hesperiaHistory) && physical.__hesperiaHistory.url !== currentUrl && physical.__hesperiaHistory.url !== expectedUrl) {
      actual = { ...actual, url: currentUrl };
      Reflect.apply(this.#replaceState, this.#history, [
        envelope(actual, this.#window.location.origin, this.#window.location.href),
        "",
        currentUrl
      ]);
    }
    this.#nextEntryId = Math.max(this.#nextEntryId, actual.id);
  }
  #notifyNativeWrite(disposition, url) {
    const entry = this.#read(url);
    if (!entry)
      return;
    for (const observer of this.#nativeWriteObservers) {
      try {
        observer(entry, disposition);
      } catch {}
    }
  }
  #lazyEnvelope(state, disposition, url) {
    const resolveUrl = typeof url === "string" ? () => url : url;
    let candidate;
    const getCandidate = () => candidate ??= this.#candidate(this.#read(), resolveUrl(), state, disposition);
    const window = this.#window;
    const metadata = {
      version: 2,
      get trackerId() {
        return getCandidate().trackerId;
      },
      get id() {
        return getCandidate().id;
      },
      get position() {
        return getCandidate().position;
      },
      origin: this.#window.location.origin,
      get url() {
        try {
          return new URL(getCandidate().url, window.location.href).href;
        } catch {
          return getCandidate().url;
        }
      },
      navigationState: undefined
    };
    const wrapped = {
      state,
      __hesperiaHistory: metadata
    };
    return wrapped;
  }
}
function restore(history, name, descriptor) {
  if (descriptor)
    Object.defineProperty(history, name, descriptor);
  else
    delete history[name];
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/async.js
function append2(parent, value, owner) {
  if (value == null || typeof value === "boolean")
    return;
  if (Array.isArray(value)) {
    for (const child of value)
      append2(parent, child, owner);
  } else if (typeof value === "string" || typeof value === "number") {
    const node = owner.context.document.createTextNode(String(value));
    owner.nodes.add(node);
    parent.appendChild(node);
  } else if (typeof value === "object" && "nodeType" in value)
    parent.appendChild(value);
  else
    throw new RenderFault("render-value", "A boundary view must return native nodes or primitive children");
}
var asyncBoundaryRecoveryRecords = new WeakMap;
var querySourcesByGraph = new WeakMap;
var activeQueryConsumers = new WeakMap;
var activeQueryGates = new WeakMap;
function holdQueryGate(source, owner) {
  const gates = activeQueryGates.get(source) ?? new Set;
  gates.add(owner);
  activeQueryGates.set(source, gates);
  return () => {
    gates.delete(owner);
    if (!gates.size)
      activeQueryGates.delete(source);
  };
}
function querySourceFor(graph, store) {
  const identity = store.value;
  let graphSources = querySourcesByGraph.get(graph);
  if (!graphSources) {
    graphSources = new WeakMap;
    querySourcesByGraph.set(graph, graphSources);
  }
  let source = graphSources.get(identity);
  if (!source) {
    source = {
      graph,
      identity,
      store,
      freshVersion: undefined,
      freshFailure: undefined,
      freshFailed: false
    };
    graphSources.set(identity, source);
  } else {
    source.store = store;
  }
  return source;
}
function asyncBoundary(parent, slot, loading, content, onReady) {
  parent.assertActive();
  const inheritedBoundary = parent.asyncBoundary;
  const owner = new Owner(parent.context, parent, parent.identity + "/" + slot);
  owner.executingBody = false;
  const document = parent.context.document;
  const fragment = document.createDocumentFragment();
  const end = document.createComment("/async");
  const start = document.createComment("async");
  owner.nodes.add(start);
  owner.nodes.add(end);
  fragment.append(start, end);
  const waiting = new Map;
  const sourceOwners = new Map;
  const ownerSources = new WeakMap;
  const resetSubscriptions = new Map;
  const observedVersions = new Map;
  const recoveryTargets = new Map;
  const gateSubscriptions = new Map;
  let generation = 0;
  let initialized = false;
  let failed = false;
  let installed = false;
  let loadingOwner;
  let contentOwner;
  let contentNodes = document.createDocumentFragment();
  let readySettled = false;
  let readyNotified = false;
  let recoveryGateGeneration = 0;
  let scheduledBuildGeneration;
  let resolveReady;
  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });
  const ownerIsUnavailable = () => {
    const state = owner.state;
    return state === "suspended" || state === "cleaning" || state === "destroyed";
  };
  const settleReady = () => {
    if (readySettled || !initialized || waiting.size)
      return;
    readySettled = true;
    resolveReady();
  };
  const currentStoresForGraph = (graph) => {
    const stores = new Set;
    for (const [store, consumers] of sourceOwners) {
      if (store.graph !== graph)
        continue;
      for (const consumer of consumers) {
        if (consumer.state !== "cleaning" && consumer.state !== "destroyed") {
          stores.add(store);
          break;
        }
      }
    }
    return stores;
  };
  const dependsOnGraph = (graph) => recoveryTargets.has(graph) || currentStoresForGraph(graph).size > 0;
  const pruneResetSubscriptions = () => {
    for (const [graph, stop] of resetSubscriptions) {
      if (dependsOnGraph(graph))
        continue;
      stop();
      resetSubscriptions.delete(graph);
      observedVersions.delete(graph);
    }
  };
  const attachQueryLease = (consumer, source, mode) => {
    let stopped = false;
    let stopValue;
    let stopPending;
    let stopStatus;
    try {
      stopPending = subscribe2(source.store.pending, () => {
        return;
      });
      stopStatus = subscribe2(source.store.status, () => {
        return;
      });
      if (mode === "value")
        stopValue = subscribe2(source.store.value, () => {
          return;
        });
    } catch (error) {
      stopValue?.();
      stopStatus?.();
      stopPending?.();
      throw error;
    }
    const active = activeQueryConsumers.get(source) ?? new Set;
    active.add(consumer);
    activeQueryConsumers.set(source, active);
    return {
      upgradeToValue() {
        if (stopped || stopValue)
          return;
        stopValue = subscribe2(source.store.value, () => {
          return;
        });
      },
      stop() {
        if (stopped)
          return;
        stopped = true;
        stopValue?.();
        stopPending?.();
        stopStatus?.();
        const remaining = activeQueryConsumers.get(source);
        remaining?.delete(consumer);
        if (remaining?.size === 0)
          activeQueryConsumers.delete(source);
      }
    };
  };
  const revalidateForActivation = (consumer, source) => {
    const { store } = source;
    if (store.pending.get())
      return;
    try {
      store.revalidate().catch((error) => reportFault(consumer, error));
    } catch (error) {
      reportFault(consumer, error);
    }
  };
  const ensureResetObservation = (graph) => {
    if (resetSubscriptions.has(graph))
      return;
    const version = graph.resetVersion.get();
    observedVersions.set(graph, version);
    const stop = subscribe2(graph.resetVersion, (nextVersion) => {
      const previousVersion = observedVersions.get(graph);
      observedVersions.set(graph, nextVersion);
      if (previousVersion === undefined || nextVersion === previousVersion)
        return;
      onGraphReset(graph, nextVersion);
    });
    resetSubscriptions.set(graph, stop);
  };
  const hasCurrentRecoverySource = (graph, source) => {
    for (let current = owner;current; current = current.parent) {
      if (asyncBoundaryRecoveryRecords.get(current)?.hasFreshSource(graph, source))
        return true;
    }
    return false;
  };
  const markFreshQueryForOwner = (consumer, graph, query) => {
    const source = querySourceFor(graph, query);
    if (hasCurrentRecoverySource(graph, source) && source.freshVersion === graph.resetVersion.get() && source.store.status.get() === "ready" && !source.store.pending.get())
      markFrameworkQueryFresh(consumer, source.identity);
  };
  const consumeQuery = (consumer, graph, query, kind) => {
    consumer.assertActive();
    const store = querySourceFor(graph, query);
    const used = ownerSources.get(consumer) ?? new Map;
    const existing = used.get(store);
    if (existing) {
      if (kind === "value" && existing.mode !== "value") {
        existing.lease?.upgradeToValue();
        existing.mode = "value";
      }
      markFreshQueryForOwner(consumer, graph, query);
      return;
    }
    const registration = { mode: kind, lease: undefined };
    used.set(store, registration);
    ownerSources.set(consumer, used);
    const consumers = sourceOwners.get(store) ?? new Set;
    consumers.add(consumer);
    sourceOwners.set(store, consumers);
    const attach = () => {
      if (registration.lease)
        return;
      registration.lease = attachQueryLease(consumer, store, registration.mode);
    };
    const detach = () => {
      const lease = registration.lease;
      registration.lease = undefined;
      lease?.stop();
    };
    try {
      if (consumer.state !== "suspended")
        attach();
      registerOwnerResourceLifecycle(consumer, {
        suspended: detach,
        resumed() {
          attach();
          if (store.store.status.get() === "empty" && !store.store.pending.get())
            revalidateForActivation(consumer, store);
        }
      });
      consumer.onRelease(() => {
        detach();
        used.delete(store);
        const remaining = sourceOwners.get(store);
        remaining?.delete(consumer);
        if (remaining?.size === 0)
          sourceOwners.delete(store);
        pruneResetSubscriptions();
      });
      ensureResetObservation(graph);
      markFreshQueryForOwner(consumer, graph, query);
    } catch (error) {
      detach();
      used.delete(store);
      consumers.delete(consumer);
      if (consumers.size === 0)
        sourceOwners.delete(store);
      pruneResetSubscriptions();
      throw error;
    }
  };
  const stopRecoveryGate = () => {
    recoveryGateGeneration++;
    const stops = [...gateSubscriptions.values()];
    gateSubscriptions.clear();
    for (const stop of stops)
      stop();
  };
  const currentRecoveryStores = () => {
    const stores = new Set;
    for (const target of recoveryTargets.values()) {
      for (const store of target.stores)
        stores.add(store);
    }
    return stores;
  };
  const scheduleFreshContent = (expectedGeneration) => {
    if (scheduledBuildGeneration === expectedGeneration)
      return;
    scheduledBuildGeneration = expectedGeneration;
    queueMicrotask(() => {
      if (scheduledBuildGeneration === expectedGeneration)
        scheduledBuildGeneration = undefined;
      if (expectedGeneration !== generation || ownerIsUnavailable())
        return;
      try {
        buildContent(expectedGeneration);
      } catch (error) {
        if (expectedGeneration !== generation)
          return;
        failed = true;
        reportFault(owner, error);
      }
    });
  };
  const recoverySourceReady = (source) => {
    const graph = source.graph;
    const target = recoveryTargets.get(graph);
    if (!target || !target.stores.has(source) || !target.freshSources.has(source) || graph.resetVersion.get() !== target.version)
      return false;
    const status = source.store.status.get();
    const ready = !source.store.pending.get() && (status === "ready" || status === "failed");
    if (ready) {
      source.freshVersion = target.version;
      source.freshFailed = status === "failed";
      source.freshFailure = status === "failed" ? source.store.error.get() : undefined;
    }
    return ready;
  };
  const startRecoveryGate = (expectedGeneration, activation) => {
    if (expectedGeneration !== generation || ownerIsUnavailable())
      return;
    stopRecoveryGate();
    if (expectedGeneration !== generation || ownerIsUnavailable())
      return;
    const gateGeneration = recoveryGateGeneration;
    const pending = currentRecoveryStores();
    if (!pending.size) {
      scheduleFreshContent(expectedGeneration);
      return;
    }
    const unresolved = new Set(pending);
    const activationRefreshPending = new Set;
    const requestFailures = new Map;
    let installingGate = true;
    const gateIsCurrent = () => gateGeneration === recoveryGateGeneration && expectedGeneration === generation && owner.state !== "suspended" && owner.state !== "cleaning" && owner.state !== "destroyed";
    const markFreshRequestStarted = (source) => {
      if (!gateIsCurrent())
        return;
      const target = recoveryTargets.get(source.graph);
      if (target?.stores.has(source) && source.graph.resetVersion.get() === target.version)
        target.freshSources.add(source);
    };
    const needsActivationRefresh = (source) => {
      const target = recoveryTargets.get(source.graph);
      return Boolean(activation && target?.refreshOnActivation.has(source));
    };
    const finishSource = (source) => {
      if (!gateIsCurrent())
        return;
      if (!unresolved.delete(source))
        return;
      activationRefreshPending.delete(source);
      const target = recoveryTargets.get(source.graph);
      if (target?.stores.has(source) && source.graph.resetVersion.get() === target.version) {
        const failedRequest = requestFailures.get(source);
        const failedStatus = source.store.status.get() === "failed";
        if (requestFailures.has(source) || failedStatus) {
          source.freshVersion = target.version;
          source.freshFailed = true;
          source.freshFailure = requestFailures.has(source) ? failedRequest : source.store.error.get();
        }
      }
      if (!unresolved.size && gateGeneration === recoveryGateGeneration) {
        const failures = [...pending].flatMap((candidate) => {
          if (requestFailures.has(candidate))
            return [requestFailures.get(candidate)];
          if (candidate.store.status.get() === "failed")
            return [candidate.store.error.get()];
          return [];
        });
        if (failures.length) {
          stopRecoveryGate();
          if (expectedGeneration !== generation || owner.state === "destroyed")
            return;
          failed = true;
          initialized = true;
          try {
            reportFault(owner, failures.length === 1 ? failures[0] : new AggregateError(failures, "Fresh query recovery failed"));
          } finally {
            if (expectedGeneration === generation)
              settleReady();
          }
        } else
          scheduleFreshContent(expectedGeneration);
      }
    };
    const checkSource = (source) => {
      if (installingGate || !gateIsCurrent())
        return;
      if (activationRefreshPending.has(source) && !source.store.pending.get())
        return;
      const status = source.store.status.get();
      if (source.store.pending.get() || status === "fetching" || status === "revalidating")
        markFreshRequestStarted(source);
      if (recoverySourceReady(source))
        finishSource(source);
    };
    const requestActivationRefresh = (source) => {
      const graph = source.graph;
      const target = recoveryTargets.get(graph);
      if (!target || !target.refreshOnActivation.delete(source))
        return;
      activationRefreshPending.add(source);
      queueMicrotask(() => {
        if (gateGeneration !== recoveryGateGeneration || expectedGeneration !== generation || owner.state === "suspended" || owner.state === "cleaning" || owner.state === "destroyed")
          return;
        if (source.store.pending.get()) {
          activationRefreshPending.delete(source);
          checkSource(source);
          return;
        }
        let request;
        try {
          request = Promise.resolve(source.store.revalidate());
        } catch (error) {
          if (!gateIsCurrent())
            return;
          activationRefreshPending.delete(source);
          requestFailures.set(source, error);
          markFreshRequestStarted(source);
          finishSource(source);
          return;
        }
        request.then(() => {
          if (gateGeneration !== recoveryGateGeneration)
            return;
          markFreshRequestStarted(source);
          activationRefreshPending.delete(source);
          checkSource(source);
        }, (error) => {
          if (gateGeneration !== recoveryGateGeneration)
            return;
          markFreshRequestStarted(source);
          activationRefreshPending.delete(source);
          requestFailures.set(source, error);
          finishSource(source);
        });
      });
    };
    try {
      for (const source of pending) {
        if (!gateIsCurrent())
          return;
        const stops = [];
        let gateActive = true;
        const releaseGateOwner = holdQueryGate(source, owner);
        const stopGate = () => {
          if (!gateActive)
            return;
          gateActive = false;
          for (const stop of stops.splice(0))
            stop();
          releaseGateOwner();
        };
        gateSubscriptions.set(source, stopGate);
        const remember = (stop) => {
          if (gateActive)
            stops.push(stop);
          else
            stop();
        };
        remember(subscribe2(source.store.value, () => checkSource(source)));
        if (!gateIsCurrent())
          return;
        remember(subscribe2(source.store.pending, () => checkSource(source)));
        if (!gateIsCurrent())
          return;
        remember(subscribe2(source.store.status, () => checkSource(source)));
        if (!gateIsCurrent())
          return;
      }
    } catch (error) {
      const current = gateIsCurrent();
      if (current)
        stopRecoveryGate();
      if (!current || expectedGeneration !== generation || ownerIsUnavailable())
        return;
      throw error;
    }
    installingGate = false;
    for (const source of pending) {
      if (!gateIsCurrent())
        return;
      const status = source.store.status.get();
      const requestActive = source.store.pending.get() || status === "fetching" || status === "revalidating";
      if (requestActive)
        markFreshRequestStarted(source);
      const mustRefresh = needsActivationRefresh(source) && !requestActive && !recoverySourceReady(source);
      if (!mustRefresh && recoverySourceReady(source)) {
        finishSource(source);
        continue;
      }
      if (needsActivationRefresh(source) && source.store.pending.get()) {
        markFreshRequestStarted(source);
        recoveryTargets.get(source.graph)?.refreshOnActivation.delete(source);
      } else if (mustRefresh) {
        requestActivationRefresh(source);
      }
      checkSource(source);
    }
  };
  const showLoading = () => {
    if (loadingOwner || owner.signal.aborted || owner.state === "suspended" || owner.state === "cleaning" || owner.state === "destroyed")
      return;
    const expectedGeneration = generation;
    if (installed) {
      let node = start.nextSibling;
      while (node && node !== end) {
        const next = node.nextSibling;
        contentNodes.appendChild(node);
        if (expectedGeneration !== generation)
          return;
        node = next;
      }
      installed = false;
      if (contentOwner)
        contentOwner.commitDeferred = true;
    }
    const nextLoadingOwner = new Owner(parent.context, owner, owner.identity + "/loading");
    loadingOwner = nextLoadingOwner;
    nextLoadingOwner.asyncBoundary = inheritedBoundary;
    const replaceStaleLoading = () => {
      if (loadingOwner === nextLoadingOwner)
        loadingOwner = undefined;
      if (nextLoadingOwner.state !== "destroyed")
        nextLoadingOwner.disposeSync();
      if (expectedGeneration === generation || loadingOwner || !waiting.size && !recoveryTargets.size || owner.state === "suspended" || owner.state === "cleaning" || owner.state === "destroyed")
        return;
      queueMicrotask(() => {
        if (expectedGeneration !== generation && !loadingOwner && (waiting.size > 0 || recoveryTargets.size > 0) && owner.state !== "suspended" && owner.state !== "cleaning" && owner.state !== "destroyed") {
          const retryGeneration = generation;
          try {
            showLoading();
          } catch (error) {
            if (retryGeneration === generation)
              reportFault(owner, error);
          }
        }
      });
    };
    try {
      const view = runRenderContext(nextLoadingOwner, () => runComponentBody(() => loading(nextLoadingOwner)));
      if (expectedGeneration !== generation) {
        replaceStaleLoading();
        return;
      }
      nextLoadingOwner.executingBody = false;
      const loadingNodes = document.createDocumentFragment();
      append2(loadingNodes, view, nextLoadingOwner);
      if (expectedGeneration !== generation) {
        replaceStaleLoading();
        return;
      }
      end.parentNode?.insertBefore(loadingNodes, end);
      if (expectedGeneration !== generation) {
        replaceStaleLoading();
        return;
      }
      if (owner.state === "mounted") {
        nextLoadingOwner.commit();
        if (expectedGeneration !== generation) {
          replaceStaleLoading();
          return;
        }
        owner.context.scheduler.requestEffects();
      }
    } catch (error) {
      const current = expectedGeneration === generation;
      if (loadingOwner === nextLoadingOwner)
        loadingOwner = undefined;
      if (nextLoadingOwner.state !== "destroyed")
        nextLoadingOwner.disposeSync(current ? error : undefined);
      if (current && expectedGeneration === generation)
        throw error;
      replaceStaleLoading();
    }
  };
  const activate = (expectedGeneration) => {
    if (expectedGeneration !== generation || !initialized || installed || failed || waiting.size || owner.state === "suspended" || owner.state === "cleaning" || owner.state === "destroyed" || !contentOwner)
      return;
    const nextContentOwner = contentOwner;
    const nextContentNodes = contentNodes;
    const oldLoadingOwner = loadingOwner;
    loadingOwner = undefined;
    oldLoadingOwner?.disposeSync();
    if (expectedGeneration !== generation || contentOwner !== nextContentOwner || ownerIsUnavailable())
      return;
    installed = true;
    end.parentNode?.insertBefore(nextContentNodes, end);
    if (expectedGeneration !== generation || contentOwner !== nextContentOwner || ownerIsUnavailable())
      return;
    nextContentOwner.commitDeferred = false;
    if (owner.state === "mounted") {
      nextContentOwner.commit();
      if (expectedGeneration !== generation || contentOwner !== nextContentOwner || owner.state !== "mounted")
        return;
      owner.context.scheduler.requestEffects();
    }
    if (expectedGeneration !== generation || !installed || contentOwner !== nextContentOwner || ownerIsUnavailable())
      return;
    const completedTargets = [...recoveryTargets.entries()];
    if (completedTargets.length)
      stopRecoveryGate();
    if (expectedGeneration !== generation)
      return;
    for (const [graph, target] of completedTargets) {
      if (recoveryTargets.get(graph) === target)
        recoveryTargets.delete(graph);
    }
    pruneResetSubscriptions();
  };
  const host = {
    owner,
    consumeQuery,
    assertQueryReadable(consumer, graph, query) {
      const source = querySourceFor(graph, query);
      const version = graph.resetVersion.get();
      const observed = observedVersions.get(graph);
      if (observed !== undefined && observed !== version) {
        observedVersions.set(graph, version);
        onGraphReset(graph, version);
      }
      const target = recoveryTargets.get(graph);
      if (!target || target.version !== version || !target.stores.has(source) || recoverySourceReady(source)) {
        if (target?.version === version && target.stores.has(source)) {
          if (source.freshVersion === version && source.freshFailed)
            throw source.freshFailure;
          if (source.store.status.get() === "failed")
            throw source.store.error.get();
        }
        return;
      }
      if (isScheduledRender(consumer))
        throw new ResetRenderSuspension;
      throw new RenderFault("query-reset-unavailable", "This query source is unavailable while its reset recovery is pending");
    },
    capture(waitOwner, promise) {
      owner.assertActive();
      const token = {};
      const tokenGeneration = generation;
      waiting.set(token, { owner: waitOwner, generation: tokenGeneration });
      if (initialized)
        showLoading();
      const release = () => {
        const captured = waiting.get(token);
        if (!captured)
          return;
        waiting.delete(token);
        waitOwner.signal.removeEventListener("abort", cancelled);
        if (captured.generation !== generation)
          return;
        activate(captured.generation);
        settleReady();
      };
      const cancelled = () => release();
      waitOwner.signal.addEventListener("abort", cancelled, { once: true });
      promise.then(() => release(), (error) => {
        const captured = waiting.get(token);
        if (captured?.generation === generation && !waitOwner.signal.aborted && owner.state !== "destroyed" && owner.state !== "cleaning") {
          failed = true;
          try {
            reportFault(waitOwner, error);
          } finally {
            waitOwner.disposeSync(error);
          }
        }
        release();
      });
    }
  };
  const snapshotSources = (graph) => {
    const stores = new Set(currentStoresForGraph(graph));
    const previous = recoveryTargets.get(graph);
    for (const store of previous?.stores ?? [])
      stores.add(store);
    const addDescendants = (structuralOwner) => {
      for (const child of structuralOwner.children) {
        const record = asyncBoundaryRecoveryRecords.get(child);
        if (record) {
          for (const store of record.sourcesFor(graph))
            stores.add(store);
        } else
          addDescendants(child);
      }
    };
    addDescendants(owner);
    return stores;
  };
  const ancestorOwnsGraph = (graph) => {
    for (let ancestor = owner.parent;ancestor; ancestor = ancestor.parent) {
      const record = asyncBoundaryRecoveryRecords.get(ancestor);
      if (record?.dependsOn(graph))
        return true;
    }
    return false;
  };
  const onGraphReset = (graph, version) => {
    if (owner.state === "cleaning" || owner.state === "destroyed" || ancestorOwnsGraph(graph))
      return;
    const stores = snapshotSources(graph);
    if (!stores.size)
      return;
    const refreshOnActivation = new Set(recoveryTargets.get(graph)?.refreshOnActivation ?? []);
    for (const store of stores) {
      const activeOwner = (activeQueryConsumers.get(store)?.size ?? 0) > 0;
      const activeGate = (activeQueryGates.get(store)?.size ?? 0) > 0;
      if (activeOwner || activeGate)
        refreshOnActivation.delete(store);
      else
        refreshOnActivation.add(store);
      store.freshVersion = undefined;
      store.freshFailure = undefined;
      store.freshFailed = false;
    }
    generation++;
    const resetGeneration = generation;
    recoveryTargets.set(graph, {
      version,
      stores,
      refreshOnActivation,
      freshSources: new Set
    });
    stopRecoveryGate();
    if (resetGeneration !== generation)
      return;
    waiting.clear();
    initialized = false;
    failed = false;
    if (installed) {
      let node = start.nextSibling;
      while (node && node !== end) {
        const next = node.nextSibling;
        contentNodes.appendChild(node);
        if (resetGeneration !== generation)
          return;
        node = next;
      }
    }
    installed = false;
    const oldContentOwner = contentOwner;
    contentOwner = undefined;
    contentNodes = document.createDocumentFragment();
    oldContentOwner?.disposeSync(new RenderFault("query-reset", "Query content was invalidated"));
    if (resetGeneration !== generation)
      return;
    if (owner.state === "suspended")
      return;
    try {
      showLoading();
      if (resetGeneration === generation)
        startRecoveryGate(resetGeneration, true);
    } catch (error) {
      if (resetGeneration !== generation)
        return;
      failed = true;
      reportFault(owner, error);
    }
  };
  const buildContent = (expectedGeneration) => {
    if (expectedGeneration !== generation || owner.state === "suspended" || owner.state === "cleaning" || owner.state === "destroyed")
      return;
    const nextOwner = new Owner(parent.context, owner, owner.identity + "/content");
    const nextOwnerIsDestroyed = () => nextOwner.state === "destroyed";
    const nextNodes = document.createDocumentFragment();
    nextOwner.commitDeferred = true;
    contentOwner = nextOwner;
    contentNodes = nextNodes;
    initialized = false;
    failed = false;
    try {
      const result = runRenderContext(nextOwner, () => runComponentBody(() => content(nextOwner)));
      nextOwner.executingBody = false;
      if (expectedGeneration !== generation || nextOwnerIsDestroyed())
        return;
      append2(nextNodes, result, nextOwner);
      if (expectedGeneration !== generation || nextOwnerIsDestroyed())
        return;
      if (waiting.size)
        showLoading();
      if (expectedGeneration !== generation || nextOwnerIsDestroyed())
        return;
      initialized = true;
      if (!readyNotified) {
        readyNotified = true;
        onReady?.(ready);
      }
      if (expectedGeneration !== generation || nextOwnerIsDestroyed())
        return;
      activate(expectedGeneration);
      if (expectedGeneration !== generation)
        return;
      settleReady();
    } catch (error) {
      if (nextOwner.state !== "destroyed")
        nextOwner.disposeSync(error);
      if (expectedGeneration !== generation)
        return;
      if (expectedGeneration === 0 && !readyNotified)
        throw error;
      failed = true;
      reportFault(owner, error);
    }
  };
  const boundaryRecord = {
    dependsOn(graph) {
      return dependsOnGraph(graph);
    },
    sourcesFor(graph) {
      return snapshotSources(graph);
    },
    hasFreshSource(graph, source) {
      const target = recoveryTargets.get(graph);
      return Boolean(target && target.version === graph.resetVersion.get() && target.stores.has(source) && target.freshSources.has(source) && source.freshVersion === target.version && source.store.status.get() === "ready" && !source.store.pending.get());
    }
  };
  asyncBoundaryRecoveryRecords.set(owner, boundaryRecord);
  owner.asyncBoundary = host;
  registerOwnerResourceLifecycle(owner, {
    suspended() {
      for (const target of recoveryTargets.values())
        for (const source of target.stores)
          target.refreshOnActivation.add(source);
      stopRecoveryGate();
    },
    resumed() {
      if (recoveryTargets.size) {
        try {
          showLoading();
          startRecoveryGate(generation, true);
        } catch (error) {
          failed = true;
          reportFault(owner, error);
        }
      } else {
        activate(generation);
      }
    }
  });
  owner.onRelease(() => {
    stopRecoveryGate();
    for (const stop of resetSubscriptions.values())
      stop();
    resetSubscriptions.clear();
    observedVersions.clear();
    recoveryTargets.clear();
    asyncBoundaryRecoveryRecords.delete(owner);
  });
  try {
    buildContent(generation);
    settleReady();
    return fragment;
  } catch (error) {
    disposeOwnerSyncPreservingFailure(owner, error);
    throw error;
  }
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/error-boundary.js
function errorBoundary(parent, slot, fallback, content, onFailure, onContentDisposed) {
  parent.assertActive();
  const owner = new Owner(parent.context, parent, `${parent.identity}/${slot}`);
  owner.executingBody = false;
  const document = owner.context.document;
  const fragment = document.createDocumentFragment();
  const start = document.createComment("error");
  const end = document.createComment("/error");
  owner.nodes.add(start);
  owner.nodes.add(end);
  fragment.append(start, end);
  const contentOwner = new Owner(owner.context, owner, `${owner.identity}/content`);
  let preparing = true;
  const preparationFaults = [];
  const disposeAfterForwarding = (error) => {
    try {
      reportFault(parent, error);
    } finally {
      if (owner.state !== "cleaning" && owner.state !== "destroyed")
        owner.disposeSync(error);
    }
  };
  const rangeParent = () => {
    const parentNode = end.parentNode;
    return parentNode && start.parentNode === parentNode ? parentNode : null;
  };
  const fail = (error) => {
    owner.assertActive();
    onFailure?.(error);
    owner.errorHandler = undefined;
    contentOwner.disposeSync(error);
    if (owner.signal.aborted)
      return;
    const presentFallback = () => {
      if (owner.state === "cleaning" || owner.state === "destroyed")
        return;
      if (!rangeParent()) {
        disposeAfterForwarding(error);
        return;
      }
      owner.context.scheduler.reconcile(() => {
        let node = start.nextSibling;
        while (node && node !== end) {
          const next = node.nextSibling;
          node.parentNode?.removeChild(node);
          node = next;
        }
        const viewOwner = new Owner(owner.context, owner, `${owner.identity}/error`);
        const readError = () => {
          viewOwner.assertReadable();
          return error;
        };
        let view;
        try {
          view = prepareTree(viewOwner, () => runComponentBody(() => fallback(viewOwner, readError)));
          viewOwner.executingBody = false;
        } catch (fallbackError) {
          reportFault(parent, fallbackError);
          return;
        }
        const insertionParent = rangeParent();
        if (!insertionParent) {
          viewOwner.disposeSync(error);
          disposeAfterForwarding(error);
          return;
        }
        try {
          insertionParent.insertBefore(view.fragment, end);
          if (owner.state === "mounted") {
            viewOwner.commit();
            owner.context.scheduler.requestEffects();
          }
        } catch (fallbackError) {
          viewOwner.disposeSync(fallbackError);
          reportFault(parent, fallbackError);
        }
      });
    };
    let selected;
    try {
      selected = onContentDisposed?.();
    } catch (selectionError) {
      disposeAfterForwarding(selectionError);
      return;
    }
    if (selected && typeof selected.then === "function") {
      Promise.resolve(selected).then(() => {
        if (!owner.signal.aborted)
          presentFallback();
      }, (selectionError) => {
        try {
          disposeAfterForwarding(selectionError);
        } catch {}
      });
      return;
    }
    if (!owner.signal.aborted)
      presentFallback();
  };
  owner.errorHandler = (error) => {
    if (preparing)
      preparationFaults.push(error);
    else
      fail(error);
  };
  owner.onCleanup(() => {
    owner.errorHandler = undefined;
  });
  try {
    let tree;
    let failure;
    try {
      tree = prepareTree(contentOwner, () => runComponentBody(() => content(contentOwner)));
      contentOwner.executingBody = false;
    } catch (error) {
      failure = { error };
    }
    preparing = false;
    if (failure) {
      owner.errorHandler = undefined;
      for (const error of preparationFaults)
        reportFault(parent, error);
      if (!owner.signal.aborted)
        fail(failure.error);
    } else if (preparationFaults.length) {
      fail(preparationFaults[0]);
      for (const error of preparationFaults.slice(1))
        reportFault(parent, error);
    } else if (!owner.signal.aborted && tree) {
      const insertionParent = rangeParent();
      if (!insertionParent) {
        const fault = new RenderFault("render-state", "Error boundary anchors must remain in the same rendered tree");
        disposeAfterForwarding(fault);
      } else
        insertionParent.insertBefore(tree.fragment, end);
    }
    return fragment;
  } catch (error) {
    disposeOwnerSyncPreservingFailure(owner, error);
    throw error;
  }
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/route-host.js
var boundarySlot = defineComponent((owner, props) => child(owner, props.children), { props: { children: { kind: "value", optional: false } } });
function moduleProps(module, inputs, children) {
  const props = { ...module.props?.(inputs) };
  if (children !== undefined)
    props.children = dynamic(() => children);
  return props;
}
function preparedWithChildren(prepared, children) {
  const entries = prepared.entries.map(([name, value]) => name === "children" ? Object.freeze([name, children]) : Object.freeze([name, value]));
  return {
    definition: prepared.definition,
    entries: Object.freeze(entries),
    schema: prepared.schema
  };
}
function asyncRouteDefinition(prepared, loading, onReady) {
  const schema = Object.fromEntries(prepared.schema);
  return defineComponent((owner, props) => {
    const incoming = Object.fromEntries(prepared.entries.map(([name]) => {
      const value = props[name];
      const slot = prepared.schema.get(name);
      return [
        name,
        slot?.kind === "value" && typeof value === "function" ? dynamic(() => value()) : value
      ];
    }));
    return asyncBoundary(owner, "filesystem-loading", (loadingOwner) => {
      const loadingInstance = instantiateComponent(loadingOwner, prepareComponent(loading, {}));
      if (loadingInstance.output instanceof Promise) {
        loadingInstance.output.catch(() => {
          return;
        });
        throw new RenderFault("route-async", "Filesystem loading views cannot be async without an enclosing boundary");
      }
      return loadingInstance.output;
    }, (contentOwner) => component(contentOwner, prepared.definition, incoming, "filesystem-page"), onReady);
  }, { props: schema });
}
function instantiatePart(owner, prepared, children, module, onContentFailure) {
  let instance;
  let contentOwner = owner;
  let handledFailure = false;
  const failureState = { handled: false };
  let ready;
  const activePrepared = module?.loading ? prepareComponent(asyncRouteDefinition(prepared, module.loading, (value) => {
    ready = value;
  }), Object.fromEntries(prepared.entries)) : prepared;
  const incoming = () => children === undefined ? activePrepared : preparedWithChildren(activePrepared, children);
  const content = (nextOwner) => {
    contentOwner = nextOwner;
    nextOwner.deferStructural = owner.deferStructural;
    instance = instantiateComponent(nextOwner, incoming());
    if (instance.output instanceof Promise) {
      instance.output.catch(() => {
        return;
      });
      throw new RenderFault("route-async", "Filesystem route components need an async boundary before route-host preparation");
    }
    return instance.output;
  };
  const body = content;
  const output = module?.error ? errorBoundary(owner, "filesystem-error", (viewOwner, readError) => {
    const fallback = instantiateComponent(viewOwner, prepareComponent(module.error, { error: readError() }));
    if (fallback.output instanceof Promise) {
      fallback.output.catch(() => {
        return;
      });
      throw new RenderFault("route-async", "Filesystem error views cannot be async without an enclosing boundary");
    }
    return fallback.output;
  }, body, (error) => {
    handledFailure = true;
    failureState.handled = true;
    failureState.error = error;
  }, module.errorStyleKey ? () => onContentFailure?.(module) : undefined) : body(owner);
  if (owner.state === "destroyed" || owner.state === "cleaning") {
    return {
      owner,
      tree: { fragment: runtimeDocument(owner) },
      instance,
      children,
      contentOwner,
      handledFailure: true,
      failureState: { handled: true, error: owner.signal.reason },
      ready
    };
  }
  const tree = prepareTree(owner, () => output);
  return { owner, tree, instance, children, contentOwner, handledFailure, failureState, ready };
}
function runtimeDocument(owner) {
  return owner.context.document.createDocumentFragment();
}
function ownerIdentity(kind, index) {
  return `route-${kind}:${index}`;
}
function createRouteHost(runtime, target) {
  const hostOwner = new Owner(runtime.context, runtime.owner, "route-host");
  const rootOutput = signal(null);
  const rootFragment = child(hostOwner, () => rootOutput.get());
  let connected = false;
  const outletStart = rootFragment.firstChild;
  target.appendChild(rootFragment);
  connected = outletStart !== null && outletStart !== undefined && outletStart.parentNode !== null;
  let active;
  let buildingCandidate;
  let disposed = false;
  let revision = 0;
  const candidates = new Set;
  hostOwner.onRelease(() => {
    disposed = true;
    for (const candidate of candidates) {
      candidate.abort();
      if (!candidate.stylesReleased) {
        candidate.stylesReleased = true;
        candidate.styles?.release();
      }
      candidate.disposed = true;
    }
    candidates.clear();
    active = undefined;
  });
  const disposeStaged = (candidate, reason) => {
    const root = candidate.staged[0];
    if (root)
      root.disposeSync(reason);
  };
  const disposeInstalled = (candidate, reason, firstLayer = 0) => {
    if (candidate.parked && candidate.parkedRoot) {
      candidate.parkedRoot.disposeSync(reason);
      return;
    }
    const root = candidate.layers[firstLayer]?.owner ?? candidate.page?.owner;
    if (!root)
      return;
    root.disposeSync(reason);
  };
  const disposeCandidate = (candidate, reason) => {
    if (candidate.disposed)
      return;
    candidate.disposed = true;
    candidate.abort();
    if (!candidate.stylesReleased) {
      candidate.stylesReleased = true;
      candidate.styles?.release();
    }
    candidates.delete(candidate);
    if (candidate.installed) {
      disposeInstalled(candidate, reason);
      if (active === candidate) {
        active = undefined;
        revision++;
      }
      return;
    }
    disposeStaged(candidate, reason);
  };
  const departingOwners = (layouts) => {
    if (!active)
      return [];
    let common = 0;
    while (common < layouts.length && common < active.layers.length && layouts[common].node === active.layers[common].module.node && layouts[common].definition === active.layers[common].module.definition)
      common++;
    return Object.freeze([active.layers[common]?.owner ?? active.page?.owner].filter(Boolean));
  };
  const prepare = (route) => {
    if (disposed || hostOwner.state === "cleaning" || hostOwner.state === "destroyed")
      throw new RenderFault("disposed", "The route host runtime has been disposed");
    if (route.inputs.signal.aborted)
      throw route.inputs.signal.reason;
    const previous = active;
    const preparedRevision = revision;
    const identityCommon = [];
    const failedLayer = previous?.layers.findIndex((layer) => layer.failureState.handled || layer.owner.state === "cleaning" || layer.owner.state === "destroyed") ?? -1;
    for (let index = 0;index < route.layouts.length; index++) {
      if (index >= failedLayer && failedLayer >= 0)
        break;
      const old = previous?.layers[index];
      const next = route.layouts[index];
      if (!old || !next || old.instance.owner.state === "cleaning" || old.instance.owner.state === "destroyed" || old.module.node !== next.node || old.module.definition !== next.definition || old.module.error !== next.error)
        break;
      identityCommon.push({ ...old, module: next });
    }
    const emptyChildren = runtime.context.document.createDocumentFragment();
    const layoutPrepared = route.layouts.map((module) => prepareComponent(module.definition, moduleProps(module, route.inputs, emptyChildren)));
    const pagePrepared = prepareComponent(route.page.definition, moduleProps(route.page, route.inputs));
    let commonCount = identityCommon.length;
    for (let index = 0;index < identityCommon.length; index++) {
      if (!canPublishComponentExcept(identityCommon[index].instance, layoutPrepared[index], new Set(["children"]))) {
        commonCount = index;
        break;
      }
    }
    const common = identityCommon.slice(0, commonCount);
    const suffixModules = route.layouts.slice(commonCount);
    const staged = [];
    try {
      let page;
      let childValue = runtime.context.document.createDocumentFragment();
      let suffixLayers = [];
      let built = false;
      let abort = () => {
        return;
      };
      const candidate = {
        route,
        common,
        commonProps: [],
        layerProps: [],
        layers: [...common],
        childValues: [],
        page: undefined,
        staged,
        root: childValue,
        abort: () => abort(),
        recovery: commonCount < identityCommon.length,
        ...route.styles ? { styles: route.styles } : {},
        styleSelection: undefined,
        installed: false,
        parked: false,
        parkedParent: undefined,
        parkedRoot: undefined,
        disposed: false,
        stylesReleased: false
      };
      const build = () => {
        if (built)
          return;
        const contentFailure = (module) => {
          if (!module.errorStyleKey)
            return;
          const selected = buildingCandidate ?? active ?? candidate;
          const shouldActivate = buildingCandidate === selected || selected.installed && active === selected;
          selected.styleSelection = module.errorStyleKey;
          if (!selected.styles)
            return;
          const preparation = selected.styles.prepareRestore?.(selected.styleSelection, selected.route.inputs.signal);
          if (preparation) {
            const ready = Promise.resolve(preparation).then(() => {
              if (selected.route.inputs.signal.aborted || selected.disposed || !shouldActivate)
                return;
              selected.styles?.activate(selected.styleSelection);
            });
            selected.styleReady = selected.styleReady ? Promise.all([selected.styleReady, ready]).then(() => {
              return;
            }) : ready;
            return ready;
          }
          if (shouldActivate)
            selected.styles.activate(selected.styleSelection);
        };
        const suffixChildOutlets = [];
        const suffixParts = [];
        let parent = common.at(-1)?.contentOwner ?? common.at(-1)?.owner ?? hostOwner;
        let parentHandledFailure = common.at(-1)?.handledFailure ?? false;
        for (let index = 0;index < suffixModules.length; index++) {
          if (parentHandledFailure)
            break;
          const owner = new Owner(runtime.context, parent, ownerIdentity("layout", common.length + index));
          owner.deferStructural = true;
          staged.push(owner);
          const childOutlet = runtime.context.document.createDocumentFragment();
          const moduleIndex = commonCount + index;
          const part = instantiatePart(owner, layoutPrepared[moduleIndex], childOutlet, suffixModules[index], contentFailure);
          if (part.owner.state === "destroyed" || part.owner.state === "cleaning") {
            parentHandledFailure = true;
            break;
          }
          suffixChildOutlets.push(childOutlet);
          suffixParts.push(part);
          parent = part.contentOwner;
          parentHandledFailure = part.handledFailure;
        }
        if (!parentHandledFailure) {
          const pageOwner = new Owner(runtime.context, parent, ownerIdentity("page", route.layouts.length));
          staged.push(pageOwner);
          if (staged[0])
            staged[0].commitDeferred = true;
          try {
            page = instantiatePart(pageOwner, pagePrepared, undefined, route.page, contentFailure);
          } catch (error) {
            reportFault(pageOwner, error);
            pageOwner.disposeSync(error);
            page = undefined;
          }
        }
        childValue = page?.tree.fragment ?? runtime.context.document.createDocumentFragment();
        if (suffixParts.length) {
          for (let index = suffixParts.length - 1;index >= 0; index--) {
            const part = suffixParts[index];
            suffixChildOutlets[index].appendChild(childValue);
            childValue = part.tree.fragment;
          }
        }
        suffixLayers = suffixParts.map((part, index) => ({
          ...part,
          module: suffixModules[index]
        }));
        const suffixChildValues = suffixChildOutlets;
        candidate.layers = [...common, ...suffixLayers];
        candidate.page = page;
        candidate.ready = Promise.all([page?.ready, candidate.styleReady]).then(() => {
          return;
        });
        candidate.root = childValue;
        const commonChildValues = common.map((_, index) => index === common.length - 1 ? childValue : previous?.childValues[index] ?? runtime.context.document.createDocumentFragment());
        candidate.childValues = [...commonChildValues, ...suffixChildValues];
        candidate.layerProps = route.layouts.map((_, index) => preparedWithChildren(layoutPrepared[index], candidate.childValues[index]));
        candidate.commonProps = common.map((layer, index) => {
          return preparedWithChildren(layoutPrepared[index], candidate.childValues[index]);
        });
        built = true;
      };
      candidate.build = () => {
        const previousBuilding = buildingCandidate;
        buildingCandidate = candidate;
        try {
          build();
        } finally {
          buildingCandidate = previousBuilding;
        }
      };
      if (commonCount === identityCommon.length)
        candidate.build();
      else {
        candidate.commonProps = common.map((_, index) => preparedWithChildren(layoutPrepared[index], previous?.childValues[index] ?? runtime.context.document.createDocumentFragment()));
      }
      const onAbort = () => disposeCandidate(candidate, route.inputs.signal.reason);
      candidates.add(candidate);
      route.inputs.signal.addEventListener("abort", onAbort, { once: true });
      abort = () => route.inputs.signal.removeEventListener("abort", onAbort);
      if (route.inputs.signal.aborted)
        onAbort();
      const routeRoot = () => candidate.layers[common.length]?.owner ?? candidate.page?.owner;
      const reparent = (owner, parent) => {
        owner.reparent(parent);
      };
      candidate.park = (preserving) => {
        if (!candidate.installed || candidate.parked || candidate.disposed)
          return;
        const retained = preserving ?? new Set;
        const root = candidate.layers.find((layer) => !retained.has(layer.owner))?.owner ?? candidate.page?.owner ?? routeRoot();
        if (!root)
          return;
        candidate.parkedParent = root.parent;
        root.suspend();
        if (root.parent !== hostOwner)
          reparent(root, hostOwner);
        candidate.parkedRoot = root;
        candidate.parked = true;
      };
      candidate.restore = () => {
        if (!candidate.installed || !candidate.parked || candidate.disposed)
          return;
        candidate.styles?.activate(candidate.styleSelection);
        const root = candidate.parkedRoot ?? routeRoot();
        if (!root)
          return;
        const parent = candidate.parkedParent && candidate.parkedParent.state !== "destroyed" ? candidate.parkedParent : hostOwner;
        const detached = [];
        const suspendedAncestors = [];
        if (root.parent !== parent && root.parent)
          reparent(root, hostOwner);
        let ancestor = parent;
        while (ancestor && ancestor.state === "suspended") {
          suspendedAncestors.push(ancestor);
          for (const child of ancestor.children.slice()) {
            if (child.state === "suspended" && child !== root) {
              reparent(child, hostOwner);
              detached.push([child, ancestor]);
            }
          }
          const prior = ancestor.parent;
          if (prior && prior.state === "suspended") {
            reparent(ancestor, hostOwner);
            detached.push([ancestor, prior]);
          }
          ancestor = prior;
        }
        for (let index = 0;index < candidate.layers.length; index++) {
          const layer = candidate.layers[index];
          const props = candidate.layerProps[index];
          if (props && layer.owner.state !== "destroyed")
            runtime.context.scheduler.reconcile(() => publishComponent(layer.instance, props));
        }
        if (candidate.common.length) {
          for (let index = 0;index < candidate.common.length; index++) {
            const layer = candidate.common[index];
            runtime.context.scheduler.reconcile(() => {
              publishComponent(layer.instance, candidate.commonProps[index]);
            });
          }
        } else {
          rootOutput.set(candidate.root);
        }
        runtime.context.scheduler.flush();
        for (const item of suspendedAncestors.slice().reverse())
          item.resume();
        for (const [owner, prior] of detached.slice().reverse()) {
          if (owner.state === "suspended" && prior.state === "mounted")
            reparent(owner, prior);
        }
        if (root.parent !== parent)
          reparent(root, parent);
        if (root.state === "suspended")
          root.resume();
        candidate.parked = false;
        candidate.parkedRoot = undefined;
        active = candidate;
        revision++;
        runtime.context.scheduler.requestEffects();
      };
      const prepared = {
        get ready() {
          return candidate.ready;
        },
        get renderFailure() {
          const failure = [...candidate.layers, ...candidate.page ? [candidate.page] : []].find((part) => part.failureState.handled);
          return failure ? { error: failure.failureState.error } : undefined;
        },
        get owners() {
          return Object.freeze([...common.map((layer) => layer.owner), ...staged]);
        },
        prepareRestore(signal) {
          return candidate.styles?.prepareRestore?.(candidate.styleSelection, signal);
        },
        prepareInstall(signal) {
          return candidate.styles?.prepareRestore?.(candidate.styleSelection, signal);
        },
        install(_options) {
          if (disposed || hostOwner.state === "cleaning" || hostOwner.state === "destroyed")
            throw new RenderFault("disposed", "The route host runtime has been disposed");
          if (candidate.disposed)
            throw new RenderFault("disposed", "The route candidate was disposed");
          if (candidate.installed || revision !== preparedRevision)
            throw new RenderFault("route-stale", "The route candidate is no longer current");
          const failedCommonIndex = common.findIndex((layer) => layer.failureState.handled);
          if (failedCommonIndex >= 0) {
            const retainedCount = failedCommonIndex + 1;
            candidate.common = common.slice(0, retainedCount);
            candidate.layers = candidate.layers.slice(0, retainedCount);
            candidate.commonProps = candidate.commonProps.slice(0, retainedCount);
            candidate.layerProps = candidate.layerProps.slice(0, retainedCount);
            candidate.childValues = candidate.childValues.slice(0, retainedCount);
          }
          const validationCommon = failedCommonIndex >= 0 ? candidate.common.slice(0, failedCommonIndex) : candidate.common;
          const invalid = validationCommon.findIndex((layer, index) => !canPublishComponentExcept(layer.instance, candidate.commonProps[index], new Set(["children"])));
          if (invalid >= 0) {
            const error = new RenderFault("route-props", `A retained route component at layer ${invalid} can no longer accept its captured props snapshot`);
            disposeCandidate(candidate, error);
            throw error;
          }
          if (candidate.recovery)
            runtime.context.scheduler.requestRecreation(previous?.layers[candidate.common.length]?.owner ?? previous?.page?.owner ?? hostOwner);
          if (!connected) {
            target.appendChild(rootFragment);
            connected = true;
          }
          if (previous && !previous.disposed) {
            previous.abort();
            if (_options?.preserving && !_options.disposePrevious)
              previous.park?.(_options.preserving);
            else {
              const retainedOutgoing = previous.layers[candidate.common.length]?.owner;
              const outgoing = retainedOutgoing && retainedOutgoing.state !== "destroyed" && retainedOutgoing.state !== "cleaning" ? retainedOutgoing : previous.page?.owner;
              if (!outgoing)
                throw new RenderFault("route-invalid", "The active route has no root owner");
              outgoing.disposeSync(new RenderFault("route-replaced", "The route was replaced"));
              previous.disposed = true;
              candidates.delete(previous);
            }
          }
          try {
            candidate.build?.();
            if (route.inputs.signal.aborted)
              throw route.inputs.signal.reason;
            candidate.styles?.activate(candidate.styleSelection);
          } catch (error) {
            candidate.abort();
            candidate.disposed = true;
            if (!candidate.stylesReleased) {
              candidate.stylesReleased = true;
              candidate.styles?.release();
            }
            candidates.delete(candidate);
            if (active === previous) {
              active = undefined;
              revision++;
            }
            disposeStaged(candidate, error);
            throw error;
          }
          if (previous && !previous.parked && !previous.stylesReleased) {
            previous.stylesReleased = true;
            previous.styles?.release();
          }
          if (candidate.common.length) {
            if (failedCommonIndex < 0)
              for (let index = 0;index < candidate.common.length; index++) {
                const layer = candidate.common[index];
                runtime.context.scheduler.reconcile(() => publishComponent(layer.instance, candidate.commonProps[index]));
              }
          } else {
            rootOutput.set(candidate.root);
          }
          const first = candidate.layers[candidate.common.length]?.owner ?? (candidate.page?.owner.state !== "destroyed" && candidate.page?.owner.state !== "cleaning" ? candidate.page?.owner : undefined) ?? candidate.layers.slice().reverse().find((layer) => layer.owner.state !== "destroyed" && layer.owner.state !== "cleaning")?.owner;
          if (!first)
            throw new RenderFault("route-invalid", "The route candidate has no root owner");
          first.commitDeferred = false;
          if (hostOwner.state === "building")
            hostOwner.commit();
          else if (first.state === "building")
            first.commit();
          candidate.installed = true;
          active = candidate;
          revision++;
          runtime.context.scheduler.flush();
          runtime.context.scheduler.requestEffects();
        },
        park: candidate.park,
        restore: candidate.restore,
        dispose(reason, preserving) {
          if (candidate.disposed)
            return;
          if (candidate.installed && preserving) {
            candidate.abort();
            const retained = new Set(preserving);
            const first = candidate.layers.findIndex((layer) => !retained.has(layer.owner));
            if (first >= 0)
              disposeInstalled(candidate, reason, first);
            else if (candidate.page && !retained.has(candidate.page.owner))
              candidate.page.owner.disposeSync(reason);
            candidate.disposed = true;
            candidates.delete(candidate);
            if (active === candidate) {
              active = undefined;
              revision++;
            }
            return;
          }
          disposeCandidate(candidate, reason ?? new RenderFault("cancelled", "Route candidate disposed"));
        }
      };
      return prepared;
    } catch (error) {
      disposeOwnerSyncPreservingFailure(staged[0], error);
      throw error;
    }
  };
  return {
    outlet: rootFragment,
    prepare,
    departingOwners,
    dispose(reason = new RenderFault("disposed", "Route host disposed")) {
      if (disposed)
        return;
      disposed = true;
      if (active)
        disposeCandidate(active, reason);
      active = undefined;
      hostOwner.disposeSync(reason);
    }
  };
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/manifest.js
var rank = { static: 0, param: 1, optional: 2, rest: 3, "optional-rest": 4 };
function compareRoutes(a, b) {
  for (let index = 0;index < Math.min(a.segments.length, b.segments.length); index++) {
    const difference = rank[a.segments[index].kind] - rank[b.segments[index].kind];
    if (difference)
      return difference;
  }
  return b.segments.length - a.segments.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
function matchSegments(pattern, path, pi = 0, ui = 0, values = {}, prefix = false) {
  if (pi === pattern.length)
    return prefix || ui === path.length ? Object.freeze(values) : null;
  const segment = pattern[pi];
  if (segment.kind === "static")
    return segment.value === path[ui] ? matchSegments(pattern, path, pi + 1, ui + 1, values, prefix) : null;
  if (segment.kind === "rest" || segment.kind === "optional-rest") {
    const allowEmpty = segment.kind === "optional-rest";
    for (let end = path.length;end >= ui + (allowEmpty ? 0 : 1); end--) {
      const captured = path.slice(ui, end);
      const result = matchSegments(pattern, path, pi + 1, end, captured.length ? { ...values, [segment.value]: Object.freeze(captured) } : values, prefix);
      if (result)
        return result;
    }
    return null;
  }
  if (ui < path.length) {
    const result = matchSegments(pattern, path, pi + 1, ui + 1, { ...values, [segment.value]: path[ui] }, prefix);
    if (result)
      return result;
  }
  return segment.kind === "optional" ? matchSegments(pattern, path, pi + 1, ui, values, prefix) : null;
}
function matchRoute(manifest, url) {
  return matchManifest(manifest, url, false);
}
function matchNotFound(manifest, url) {
  return matchManifest(manifest, url, true);
}
function matchManifest(manifest, url, notFound) {
  const parts = url.pathname.split("/");
  if (parts[0] === "")
    parts.shift();
  if (parts.at(-1) === "")
    parts.pop();
  let decoded;
  try {
    decoded = parts.map(decodeURIComponent);
  } catch {
    return null;
  }
  const ancestors = new Map;
  const visit = (node, chain) => {
    const next = Object.freeze([...chain, node]);
    ancestors.set(node, next);
    for (const child of node.children)
      visit(child, next);
  };
  visit(manifest.root, []);
  const candidates = notFound ? [...ancestors.keys()].filter((node) => node.files.notFound).sort(compareRoutes) : manifest.routes;
  for (const leaf of candidates) {
    const params = matchSegments(leaf.segments, decoded, 0, 0, {}, notFound);
    if (params)
      return Object.freeze({ leaf, chain: ancestors.get(leaf), params });
  }
  return null;
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/query.js
function readonlyQueryParams(search) {
  const params = new URLSearchParams(search);
  const deny = () => {
    throw new RenderFault("query-readonly", "Query parameters change through navigation, not the read-only view");
  };
  const view = Object.freeze({
    size: params.size,
    get: (name) => params.get(name),
    getAll: (name) => params.getAll(name),
    has: (name, value) => value === undefined ? params.has(name) : params.has(name, value),
    keys: () => params.keys(),
    values: () => params.values(),
    entries: () => params.entries(),
    [Symbol.iterator]: () => params.entries(),
    forEach(callback, thisArg) {
      params.forEach((value, key) => callback.call(thisArg, value, key, view));
    },
    toString: () => params.toString(),
    append: deny,
    delete: deny,
    set: deny,
    sort: deny
  });
  return view;
}
function createQueryParams(search, signalLifetime, cleaning = () => false) {
  const source = signal(readonlyQueryParams(search));
  const assertLive = () => {
    if (signalLifetime.aborted && !cleaning())
      throw new RenderFault("disposed", "The query view belongs to a disposed route");
  };
  return {
    read() {
      assertLive();
      return source.get();
    },
    update(next) {
      assertLive();
      if (source.get().toString() !== new URLSearchParams(next).toString())
        source.set(readonlyQueryParams(next));
    }
  };
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/page-cache.js
class PageCache {
  entries = new Map;
  keys = new Map;
  order = [];
  capacity;
  constructor(limit) {
    if (!Number.isSafeInteger(limit) || limit < 0)
      throw new RangeError("A page-cache limit must be a non-negative safe integer");
    this.capacity = limit;
  }
  get size() {
    return this.order.length;
  }
  get limit() {
    return this.capacity;
  }
  get(key) {
    return this.entries.get(key);
  }
  alias(key, value) {
    if (!this.keys.has(value))
      throw new Error("Cannot alias a route that is not retained");
    const previous = this.entries.get(key);
    if (previous === value)
      return;
    if (previous)
      this.removeKey(key, previous);
    this.entries.set(key, value);
    this.keys.get(value).add(key);
    if (previous && !this.keys.has(previous))
      previous.dispose();
  }
  add(key, value) {
    if (this.capacity === 0)
      return;
    const previous = this.entries.get(key);
    if (previous === value)
      return;
    if (previous)
      this.removeKey(key, previous);
    const existingKeys = this.keys.get(value);
    if (existingKeys) {
      this.entries.set(key, value);
      existingKeys.add(key);
      if (previous && !this.keys.has(previous))
        previous.dispose();
      return;
    }
    this.entries.set(key, value);
    this.keys.set(value, new Set([key]));
    this.order.push(value);
    const removed = previous && !this.keys.has(previous) ? [previous] : [];
    while (this.order.length > this.capacity) {
      const oldest = this.order[0];
      this.removeValue(oldest, false);
      removed.push(oldest);
    }
    this.disposeValues(removed);
  }
  removeKey(key, expected) {
    const value = this.entries.get(key);
    if (!value || expected && value !== expected)
      return;
    this.entries.delete(key);
    const aliases = this.keys.get(value);
    aliases?.delete(key);
    if (aliases?.size === 0)
      this.removeValue(value, false);
  }
  delete(value, reason) {
    if (!this.keys.has(value))
      return;
    this.removeValue(value, true, reason);
  }
  deleteMatching(predicate, reason) {
    const removed = this.order.filter(predicate);
    for (const value of removed)
      this.removeValue(value, false);
    this.disposeValues(removed, reason);
  }
  release(value) {
    this.removeValue(value, false);
  }
  clear(reason) {
    const removed = this.order.slice();
    this.entries.clear();
    this.keys.clear();
    this.order.length = 0;
    this.disposeValues(removed, reason);
  }
  setLimit(limit, reason) {
    if (!Number.isSafeInteger(limit) || limit < 0)
      throw new RangeError("A page-cache limit must be a non-negative safe integer");
    this.capacity = limit;
    const removed = [];
    while (this.order.length > limit) {
      const oldest = this.order[0];
      this.removeValue(oldest, false);
      removed.push(oldest);
    }
    this.disposeValues(removed, reason);
  }
  removeValue(value, destroy, reason) {
    const aliases = this.keys.get(value);
    if (!aliases)
      return;
    for (const key of aliases)
      this.entries.delete(key);
    this.keys.delete(value);
    const index = this.order.indexOf(value);
    if (index >= 0)
      this.order.splice(index, 1);
    if (destroy)
      value.dispose(reason);
  }
  disposeValues(values, reason) {
    const errors = [];
    for (const value of values) {
      try {
        value.dispose(reason);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      throw new AggregateError(errors, "Cached page cleanup failed");
  }
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/native-navigation.js
function supportsNativeNavigation(window) {
  const candidate = window;
  return candidate.navigation !== undefined && typeof candidate.NavigateEvent?.prototype?.intercept === "function" && typeof candidate.NavigationPrecommitController === "function";
}
function nativeNavigationFor(window) {
  if (!supportsNativeNavigation(window))
    return;
  return window.navigation;
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/browser-history.js
var unsupported = (message) => new Error(`Browser history traversal is unsupported: ${message}`);
function readNavigationEntry(entry) {
  return {
    key: entry.key,
    index: entry.index,
    url: entry.url ?? "",
    state: entry.getState()
  };
}
function navigationFor(window) {
  const navigation = nativeNavigationFor(window);
  if (!navigation || !navigation.currentEntry || typeof navigation.addEventListener !== "function")
    return;
  return navigation;
}
function installBrowserHistory(options) {
  const navigation = navigationFor(options.window);
  if (navigation)
    return installNavigation(options, navigation);
  return installHistory(options);
}
function installNavigation(options, navigation) {
  let disposed = false;
  let generation = 0;
  let programmaticGeneration = 0;
  let current = readNavigationEntry(navigation.currentEntry);
  const states = new Map([[current.key, current.state]]);
  const logicalEntries = new Map;
  const trackedCurrent = options.readEntry?.(current.url);
  if (trackedCurrent) {
    current = {
      ...current,
      position: trackedCurrent.position,
      history: trackedCurrent.history
    };
    states.set(current.key, current.state);
    logicalEntries.set(current.key, trackedCurrent);
  }
  let restoringKey;
  let programmaticCandidate;
  const clearProgrammaticCandidate = (candidate) => {
    if (programmaticCandidate !== candidate)
      return;
    candidate.signal.removeEventListener("abort", candidate.onAbort);
    programmaticCandidate = undefined;
  };
  const activeProgrammaticCandidate = () => {
    const candidate = programmaticCandidate;
    if (!candidate)
      return;
    if (candidate.generation !== programmaticGeneration || candidate.signal.aborted) {
      clearProgrammaticCandidate(candidate);
      return;
    }
    return candidate;
  };
  const matchesProgrammaticCandidate = (candidate, physical) => {
    if (physical.url !== candidate.url)
      return false;
    if (candidate.key)
      return physical.key === candidate.key;
    return candidate.navigationType === "replace" || physical.key !== candidate.sourceKey;
  };
  const associateProgrammaticCandidate = (candidate, physical) => {
    if (!matchesProgrammaticCandidate(candidate, physical))
      return;
    const physicalEntry = readNavigationEntry(physical);
    const logicalEntry = candidate.logicalEntry;
    if (logicalEntry) {
      logicalEntries.set(physicalEntry.key, logicalEntry);
      current = {
        ...physicalEntry,
        position: logicalEntry.position ?? logicalEntry.index,
        history: logicalEntry.history
      };
      clearProgrammaticCandidate(candidate);
    } else {
      logicalEntries.delete(physicalEntry.key);
      current = physicalEntry;
    }
    states.set(current.key, current.state);
  };
  const onCurrentEntryChange = () => {
    if (disposed)
      return;
    const candidate = activeProgrammaticCandidate();
    const physical = navigation.currentEntry;
    if (!candidate || !physical || !matchesProgrammaticCandidate(candidate, physical))
      return;
    associateProgrammaticCandidate(candidate, physical);
  };
  const onProgrammaticNavigate = (event) => {
    const candidate = programmaticCandidate;
    programmaticGeneration++;
    if (candidate)
      clearProgrammaticCandidate(candidate);
    const source = event.destination;
    if (disposed || event.navigationType === "traverse" || !event.canIntercept || source.url === null)
      return;
    const destination = readNavigationEntry(source);
    if (options.canNavigate && !options.canNavigate(destination, event))
      return;
    if (!options.onNavigate) {
      if (event.navigationType !== "push" && event.navigationType !== "replace")
        return;
      const candidateGeneration = programmaticGeneration;
      const pending = {
        generation: candidateGeneration,
        key: destination.key,
        url: destination.url,
        sourceKey: navigation.currentEntry?.key ?? current.key,
        navigationType: event.navigationType,
        signal: event.signal,
        onAbort: () => clearProgrammaticCandidate(pending)
      };
      programmaticCandidate = pending;
      event.signal.addEventListener("abort", pending.onAbort, { once: true });
      if (event.signal.aborted)
        clearProgrammaticCandidate(pending);
      return;
    }
    const transaction = ++generation;
    let result;
    let finished = false;
    const complete = async () => {
      if (finished || disposed || transaction !== generation || event.signal.aborted)
        return;
      finished = true;
      const physical = navigation.currentEntry;
      if (physical) {
        const physicalEntry = readNavigationEntry(physical);
        current = result?.logicalEntry ? {
          ...physicalEntry,
          position: result.logicalEntry.position,
          history: result.logicalEntry
        } : physicalEntry;
        states.set(current.key, current.state);
        if (current.history)
          logicalEntries.set(current.key, current);
      }
      try {
        await result?.afterCommit?.();
      } catch (error) {
        if (!disposed && transaction === generation && !event.signal.aborted)
          options.onError?.(error);
        return;
      }
      if (disposed || transaction !== generation || event.signal.aborted)
        return;
      if (result?.logicalEntry) {
        const committed = {
          ...current,
          position: result.logicalEntry.position,
          history: result.logicalEntry
        };
        current = committed;
        logicalEntries.set(committed.key, committed);
        options.onCommit?.(committed, result);
      } else if (current)
        options.onCommit?.(current, result);
    };
    try {
      event.intercept({
        focusReset: "manual",
        scroll: "manual",
        precommitHandler: async (controller) => {
          const handled = await options.onNavigate(destination, event);
          if (!handled)
            return;
          if (disposed || transaction !== generation || event.signal.aborted)
            throw new DOMException("Navigation superseded", "AbortError");
          result = handled;
          if (handled.status !== "committed")
            throw handled.reason ?? new DOMException("Navigation denied", "AbortError");
          if (handled.url && handled.url !== destination.url)
            controller.redirect(handled.url);
          controller.addHandler(complete);
        }
      });
    } catch (error) {
      if (!disposed && transaction === generation)
        options.onError?.(error);
    }
  };
  const listener = (event) => {
    if (event.navigationType !== "traverse")
      return onProgrammaticNavigate(event);
    programmaticGeneration++;
    if (programmaticCandidate)
      clearProgrammaticCandidate(programmaticCandidate);
    if (disposed || !event.canIntercept)
      return;
    const destinationRecord = readNavigationEntry(event.destination);
    if (options.canNavigate && !options.canNavigate(destinationRecord, event))
      return;
    const logical = logicalEntries.get(destinationRecord.key);
    const destination = logical ? {
      ...destinationRecord,
      position: logical.position,
      history: logical.history
    } : states.has(destinationRecord.key) ? { ...destinationRecord, state: states.get(destinationRecord.key) } : destinationRecord;
    let redirectedHistoryState = logical ? logical.state : destination.state;
    if (destination.key === restoringKey) {
      restoringKey = undefined;
      current = destination;
      return;
    }
    if (destination.key === current.key)
      return;
    const transaction = ++generation;
    let precommitted = false;
    let committed = false;
    let redirectedUrl;
    let redirectedNavigationState;
    let afterCommit;
    let traversalResult;
    const run = () => {
      const tracked = !logical && !precommitted ? options.readEntry?.(destination.url) : undefined;
      const effective = tracked ? {
        ...destination,
        position: tracked.position,
        history: tracked.history
      } : destination;
      if (tracked) {
        redirectedHistoryState = tracked.state;
        states.set(effective.key, effective.state);
      }
      return options.onTraverse(effective, event.signal);
    };
    const finish = () => {
      if (committed || disposed || transaction !== generation || event.signal.aborted)
        return;
      committed = true;
      const complete = (entry) => {
        if (disposed || transaction !== generation || event.signal.aborted)
          return;
        try {
          const result = afterCommit?.();
          if (result && typeof result.then === "function") {
            Promise.resolve(result).then(() => {
              if (!disposed && transaction === generation && !event.signal.aborted)
                options.onCommit?.(entry);
            }, (error) => {
              if (!disposed && transaction === generation && !event.signal.aborted)
                options.onError?.(error);
            });
            return;
          }
        } catch (error) {
          options.onError?.(error);
          return;
        }
        if (disposed || transaction !== generation || event.signal.aborted)
          return;
        options.onCommit?.(entry, traversalResult);
      };
      const afterNavigationTransition = (entry) => {
        const transition = navigation.transition;
        if (!transition) {
          complete(entry);
          return;
        }
        transition.finished.then(() => complete(entry), (error) => {
          if (!disposed && transaction === generation && !event.signal.aborted)
            options.onError?.(error);
        });
      };
      if (redirectedUrl && options.window.location.href !== redirectedUrl) {
        try {
          options.window.history.replaceState(redirectedHistoryState, "", redirectedUrl);
        } catch (error) {
          options.onError?.(error);
        }
      }
      const physical = navigation.currentEntry;
      if (redirectedUrl) {
        current = { ...current, url: redirectedUrl, state: redirectedNavigationState };
        states.set(current.key, current.state);
        afterNavigationTransition(current);
        return;
      }
      const committedEntry = physical && (physical.key !== current.key || physical.url !== current.url) ? {
        ...readNavigationEntry(physical),
        ...physical.key === destination.key && physical.url === destination.url ? { position: destination.position, history: destination.history } : {}
      } : destination;
      const state = states.has(committedEntry.key) ? states.get(committedEntry.key) : committedEntry.state;
      current = { ...committedEntry, state };
      states.set(current.key, current.state);
      afterNavigationTransition(current);
    };
    const restore = () => {
      const delta = current.index - destination.index;
      if (delta === 0)
        return;
      restoringKey = current.key;
      try {
        options.window.history.go(delta);
      } catch (error) {
        restoringKey = undefined;
        options.onError?.(error);
      }
    };
    try {
      event.intercept({
        focusReset: "manual",
        scroll: "manual",
        precommitHandler: async (controller) => {
          precommitted = true;
          const result = await run();
          if (disposed || transaction !== generation || event.signal.aborted)
            throw new DOMException("Navigation superseded", "AbortError");
          if (result.status !== "committed")
            throw result.reason ?? new DOMException("Navigation denied", "AbortError");
          traversalResult = result;
          afterCommit = result.afterCommit;
          if (result.url && result.url !== destination.url) {
            redirectedUrl = result.url;
            redirectedNavigationState = destination.state;
            try {
              controller.redirect(result.url);
            } catch (error) {
              options.onError?.(error);
            }
            controller.addHandler(finish);
            return;
          }
          controller.addHandler(finish);
        },
        handler: async () => {
          if (precommitted)
            return;
          try {
            const result = await run();
            if (disposed || transaction !== generation || event.signal.aborted)
              return;
            if (result.status === "committed") {
              traversalResult = result;
              afterCommit = result.afterCommit;
              if (result.url && result.url !== destination.url) {
                redirectedUrl = result.url;
                redirectedNavigationState = destination.state;
              }
              finish();
            } else
              restore();
          } catch (error) {
            if (disposed || transaction !== generation || event.signal.aborted)
              return;
            options.onError?.(error);
            restore();
          }
        }
      });
    } catch (error) {
      options.onError?.(error);
    }
  };
  navigation.addEventListener("navigate", listener);
  if (!options.onNavigate)
    navigation.addEventListener("currententrychange", onCurrentEntryChange);
  return {
    mode: "navigation",
    get current() {
      return current;
    },
    notifyCommitted(entry) {
      const candidate = activeProgrammaticCandidate();
      if (candidate) {
        if (entry.url !== candidate.url)
          return;
        candidate.logicalEntry = entry;
        const physical = navigation.currentEntry;
        if (physical && matchesProgrammaticCandidate(candidate, physical))
          associateProgrammaticCandidate(candidate, physical);
        return;
      }
      const physical = navigation.currentEntry;
      if (!physical) {
        current = entry;
        states.set(current.key, current.state);
        return;
      }
      const physicalEntry = readNavigationEntry(physical);
      if (physicalEntry.url !== entry.url)
        return;
      logicalEntries.set(physicalEntry.key, entry);
      current = {
        ...physicalEntry,
        position: entry.position ?? entry.index,
        history: entry.history
      };
      states.set(current.key, current.state);
    },
    dispose() {
      if (disposed)
        return;
      disposed = true;
      generation++;
      programmaticGeneration++;
      if (programmaticCandidate)
        clearProgrammaticCandidate(programmaticCandidate);
      navigation.removeEventListener("navigate", listener);
      if (!options.onNavigate)
        navigation.removeEventListener("currententrychange", onCurrentEntryChange);
    }
  };
}
function installHistory(options) {
  if (!options.readEntry)
    throw new Error("The legacy browser history adapter requires readEntry");
  let disposed = false;
  let restoringPosition;
  let current = options.readEntry(options.window.location.href);
  let pending;
  let pendingEntry;
  const listener = () => {
    if (disposed)
      return;
    const destination = options.readEntry(options.window.location.href);
    if (restoringPosition !== undefined && destination?.position === restoringPosition) {
      restoringPosition = undefined;
      current = destination;
      return;
    }
    if (!destination || current?.position === undefined || destination.position === undefined) {
      const error = unsupported("the traversed entry has no tracked position");
      options.onTraversalRejected?.(destination, error);
      options.onError?.(error);
      return;
    }
    if (pendingEntry)
      options.onTraversalRejected?.(pendingEntry, new DOMException("Traversal superseded", "AbortError"));
    pending?.abort();
    const controller = new AbortController;
    pending = controller;
    pendingEntry = destination;
    const previous = current;
    let hashChanged = false;
    if (previous) {
      try {
        hashChanged = new URL(previous.url, options.window.location.href).hash !== new URL(destination.url, options.window.location.href).hash;
      } catch {
        hashChanged = false;
      }
    }
    let hashObserved = !hashChanged;
    let accepted;
    let removeHashBarrier = () => {
      return;
    };
    const completeCommitted = async () => {
      if (!accepted || accepted.afterCommit && !hashObserved || disposed || controller.signal.aborted || pending !== controller)
        return;
      removeHashBarrier();
      try {
        await accepted.afterCommit?.();
      } catch (error) {
        if (pending === controller)
          pending = undefined;
        if (pendingEntry === destination)
          pendingEntry = undefined;
        options.onTraversalRejected?.(destination, error);
        options.onError?.(error);
        return;
      }
      if (disposed || controller.signal.aborted || pending !== controller)
        return;
      let committedDestination = destination;
      if (accepted.url && accepted.url !== destination.url) {
        try {
          options.window.history.replaceState(destination.state, "", accepted.url);
          committedDestination = options.readEntry?.(accepted.url) ?? {
            ...destination,
            url: accepted.url
          };
        } catch (error) {
          options.onError?.(error);
        }
      }
      pending = undefined;
      pendingEntry = undefined;
      current = committedDestination;
      options.onCommit?.(committedDestination, accepted);
    };
    if (hashChanged) {
      const onHashChange = (event) => {
        const newUrl = event.newURL;
        if (newUrl) {
          try {
            const expected = new URL(destination.url, options.window.location.href);
            const actual = new URL(newUrl, expected.href);
            if (actual.origin !== expected.origin || actual.pathname !== expected.pathname || actual.search !== expected.search || actual.hash !== expected.hash)
              return;
          } catch {
            return;
          }
        }
        hashObserved = true;
        removeHashBarrier();
        completeCommitted();
      };
      removeHashBarrier = () => {
        options.window.removeEventListener("hashchange", onHashChange);
        controller.signal.removeEventListener("abort", removeHashBarrier);
      };
      options.window.addEventListener("hashchange", onHashChange);
      controller.signal.addEventListener("abort", removeHashBarrier, { once: true });
      if (controller.signal.aborted)
        removeHashBarrier();
    }
    Promise.resolve().then(() => options.onTraverse(destination, controller.signal)).then((result) => {
      if (disposed || controller.signal.aborted || pending !== controller)
        return;
      if (result.status === "committed") {
        accepted = result;
        options.onTraversalAccepted?.(destination, result);
        completeCommitted();
        return;
      }
      options.onTraversalRejected?.(destination, result.reason ?? new DOMException("Navigation denied", "AbortError"));
      removeHashBarrier();
      pending = undefined;
      pendingEntry = undefined;
      const delta = current.position - destination.position;
      if (delta === 0)
        return;
      restoringPosition = current.position;
      try {
        options.window.history.go(delta);
      } catch (error) {
        restoringPosition = undefined;
        options.onError?.(error);
      }
    }, (error) => {
      if (disposed || controller.signal.aborted || pending !== controller)
        return;
      removeHashBarrier();
      pending = undefined;
      pendingEntry = undefined;
      options.onTraversalRejected?.(destination, error);
      options.onError?.(error);
      const delta = current.position - destination.position;
      if (delta === 0)
        return;
      restoringPosition = current.position;
      try {
        options.window.history.go(delta);
      } catch (restoreError) {
        restoringPosition = undefined;
        options.onError?.(restoreError);
      }
    });
  };
  options.window.addEventListener("popstate", listener);
  return {
    mode: "history",
    get current() {
      return current;
    },
    notifyCommitted(entry) {
      current = entry;
      options.onEntryChange?.(entry);
    },
    dispose() {
      if (disposed)
        return;
      disposed = true;
      pending?.abort();
      options.window.removeEventListener("popstate", listener);
    }
  };
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/presentation.js
class RoutePresentation {
  window;
  previousScrollRestoration;
  focusEpoch = 0;
  scrollEpoch = 0;
  lastScrollPosition;
  lastFocused = null;
  announce;
  announcementRegion;
  temporary = new Set;
  focusChanged = () => {
    this.focusEpoch++;
    this.lastFocused = this.window.document.activeElement;
  };
  scrollIntent = () => {
    this.scrollEpoch++;
  };
  scrollChanged = (event) => {
    if (event.target === this.window || event.target === this.window.document) {
      const position = [this.window.scrollX, this.window.scrollY];
      if (position[0] === this.lastScrollPosition[0] && position[1] === this.lastScrollPosition[1])
        return;
      this.lastScrollPosition = position;
    }
    this.scrollIntent();
  };
  constructor(window, announce) {
    this.window = window;
    this.previousScrollRestoration = window.history.scrollRestoration;
    this.lastScrollPosition = [window.scrollX, window.scrollY];
    window.history.scrollRestoration = "manual";
    if (announce)
      this.announce = announce;
    else {
      const region = window.document.createElement("div");
      region.setAttribute("role", "status");
      region.setAttribute("aria-live", "polite");
      region.setAttribute("aria-atomic", "true");
      region.style.cssText = "position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap";
      window.document.body.appendChild(region);
      this.announcementRegion = region;
      this.announce = (message) => {
        region.textContent = message;
      };
    }
    window.document.addEventListener("focusin", this.focusChanged);
    window.addEventListener("scroll", this.scrollChanged, true);
    window.addEventListener("wheel", this.scrollIntent, { passive: true });
    window.addEventListener("touchmove", this.scrollIntent, { passive: true });
  }
  begin() {
    this.lastScrollPosition = [this.window.scrollX, this.window.scrollY];
    return { focus: this.focusEpoch, scroll: this.scrollEpoch };
  }
  capture() {
    const document = this.window.document;
    const focused = document.activeElement;
    const meaningful = focused !== document.body && focused !== document.documentElement;
    return {
      focus: meaningful && focused ? new WeakRef(focused) : undefined,
      focusId: meaningful && focused?.id ? focused.id : undefined,
      scroll: [this.window.scrollX, this.window.scrollY]
    };
  }
  commit(route, url, interaction, restoration) {
    const document = this.window.document;
    const moveFocus = interaction.focus === this.focusEpoch || this.lastFocused !== null && (!this.lastFocused.isConnected || this.lastFocused.closest("[hidden], [inert], [disabled]") !== null);
    const moveScroll = interaction.scroll === this.scrollEpoch;
    if (route.title !== undefined)
      document.title = route.title;
    if (route.language !== undefined)
      document.documentElement.lang = route.language;
    let fragment = null;
    const hash = new URL(url).hash;
    if (hash) {
      try {
        fragment = document.getElementById(decodeURIComponent(hash.slice(1)));
      } catch {}
    }
    if (moveFocus) {
      const requested = route.focusTarget ? document.querySelector(route.focusTarget) : null;
      const saved = restoration?.focus?.deref();
      const restored = saved?.isConnected && saved.ownerDocument === document ? saved : restoration?.focusId ? document.getElementById(restoration.focusId) : null;
      const candidates = [
        requested,
        restored,
        fragment,
        ...document.querySelectorAll("main, [role='main']"),
        ...document.querySelectorAll("h1, h2, h3, h4, h5, h6")
      ];
      for (const target of new Set(candidates)) {
        if (!target || !("focus" in target) || typeof target.focus !== "function" || target === document.body || target === document.documentElement || target.closest("[hidden], [inert], [disabled]"))
          continue;
        let clearTemporary;
        if (target.tabIndex < 0 && !target.hasAttribute("tabindex")) {
          target.setAttribute("tabindex", "-1");
          const clear = () => {
            if (target.getAttribute("tabindex") === "-1")
              target.removeAttribute("tabindex");
            target.removeEventListener("blur", clear);
            this.temporary.delete(clear);
          };
          this.temporary.add(clear);
          clearTemporary = clear;
          target.addEventListener("blur", clear, { once: true });
          route.owners[0]?.onRelease(clear);
        }
        target.focus({ preventScroll: true });
        if (document.activeElement === target)
          break;
        clearTemporary?.();
      }
    }
    if (moveScroll) {
      if (fragment && !route.scroll && !restoration)
        fragment.scrollIntoView();
      else {
        const position = route.scroll ?? restoration?.scroll ?? [0, 0];
        this.window.scrollTo(position[0], position[1]);
      }
    }
    const announcement = route.announcement ?? document.title;
    if (announcement.trim())
      this.announce(announcement);
    else
      route.owners[0]?.context.warn("A committed page needs a document title or an announcement label");
  }
  dispose() {
    if (this.window.history.scrollRestoration === "manual")
      this.window.history.scrollRestoration = this.previousScrollRestoration;
    this.window.document.removeEventListener("focusin", this.focusChanged);
    this.window.removeEventListener("scroll", this.scrollChanged, true);
    this.window.removeEventListener("wheel", this.scrollIntent);
    this.window.removeEventListener("touchmove", this.scrollIntent);
    for (const clear of this.temporary)
      clear();
    this.announcementRegion?.remove();
  }
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/navigation-url.js
var URL_BASE = "https://hesperia.invalid";
function normalizeMountPath(value = "/") {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//"))
    throw new RenderFault("navigation-mount", "The application mount must be an absolute pathname");
  if (/[?#\\]/.test(value) || /%(?:2f|5c)/i.test(value))
    throw new RenderFault("navigation-mount", "The application mount must be a canonical pathname");
  let parsed;
  try {
    parsed = new URL(value, URL_BASE);
  } catch {
    throw new RenderFault("navigation-mount", "The application mount must be a valid pathname");
  }
  if (parsed.origin !== URL_BASE || parsed.search || parsed.hash)
    throw new RenderFault("navigation-mount", "The application mount must be a pathname only");
  const pathname = parsed.pathname.replace(/\/+$/, "") || "/";
  for (const segment of pathname.split("/")) {
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new RenderFault("navigation-mount", "The application mount contains invalid escaping");
    }
    if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\\"))
      throw new RenderFault("navigation-mount", "The application mount contains an invalid segment");
  }
  return pathname;
}
function resolveNavigationTarget(target, currentHref, mountPath) {
  const raw = String(target);
  let explicit;
  try {
    explicit = new URL(raw);
  } catch {
    explicit = undefined;
  }
  if (explicit)
    return explicit;
  const current = new URL(currentHref);
  const targetUrl = raw.startsWith("/") && !raw.startsWith("//") ? new URL(`${mountPath === "/" ? "" : mountPath}${raw}`, current) : new URL(raw, current);
  if (targetUrl.origin !== current.origin || !isWithinMount(targetUrl.pathname, mountPath))
    throw new RenderFault("navigation-mount-escape", "This relative destination leaves the application mount; use a full URL or the browser Navigation API");
  return targetUrl;
}
function isWithinMount(pathname, mountPath) {
  if (mountPath === "/")
    return pathname.startsWith("/");
  return pathname === mountPath || pathname.startsWith(`${mountPath}/`);
}
function browserHref(target, currentHref) {
  if (target.origin !== new URL(currentHref).origin)
    return target.href;
  return `${target.pathname}${target.search}${target.hash}`;
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/development.js
var matchers = new WeakMap;
var reloadChecks = new WeakMap;
function bindDevelopmentRouteMatcher(router, match) {
  matchers.set(router, match);
}
function developmentRouteId(router, url) {
  return matchers.get(router)?.(url);
}
function installDevelopmentReloadCheck(window, check) {
  reloadChecks.set(window, check);
  return () => {
    if (reloadChecks.get(window) === check)
      reloadChecks.delete(window);
  };
}
function requiresDevelopmentReload(window, url) {
  return reloadChecks.get(window)?.(url) ?? false;
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/navigation.js
var departures = new WeakMap;
function snapshotParams(params) {
  return Object.freeze(Object.fromEntries(Object.entries(params).map(([name, value]) => [
    name,
    Array.isArray(value) ? Object.freeze([...value]) : value
  ])));
}
function browserHistoryEntry(entry) {
  return {
    key: `hesperia-${entry.trackerId}-${entry.id}`,
    index: entry.position,
    url: entry.url,
    state: entry.state,
    position: entry.position,
    history: entry
  };
}

class Router {
  options;
  history;
  pageCache;
  presentation;
  presentationSnapshots = new Map;
  historyNavigation;
  historyObservers = new Set;
  pending;
  restoreAfterCancellation;
  active;
  disposed = false;
  navigationRevision = 0;
  listeners = new Set;
  constructor(options) {
    this.options = options;
    const limit = options.pageCacheSize ?? 5;
    if (!Number.isSafeInteger(limit) || limit < 0)
      throw new RenderFault("navigation-cache", "pageCacheSize must be a non-negative safe integer");
    this.pageCache = new PageCache(limit);
    this.history = installHistoryTracking(options.window);
    this.presentation = new RoutePresentation(options.window, options.announce);
    const removeHistoryObserver = this.history.observeNativeWrites((entry, disposition) => {
      if (this.disposed)
        return;
      if (this.active) {
        const activeUrl = new URL(this.active.url);
        const entryUrl = new URL(entry.url);
        if (activeUrl.origin === entryUrl.origin && activeUrl.pathname === entryUrl.pathname) {
          this.active.url = entry.url;
          this.active.state = entry.state;
          this.active.entry = entry;
          this.active.keys.add(entry.id);
        }
      }
      this.notifyHistoryCommitted(entry, disposition, false);
    });
    this.listeners.add(removeHistoryObserver);
    const invalidRoutes = new Set;
    let invalidShared = false;
    const matchesInvalidRoute = (url) => {
      const routeId = developmentRouteId(this, url);
      return url.origin === options.window.location.origin && routeId !== undefined && (invalidShared || invalidRoutes.has(routeId));
    };
    this.listeners.add(installDevelopmentReloadCheck(options.window, matchesInvalidRoute));
    const sourceRemoval = (event) => {
      const detail = event.detail;
      if (typeof detail !== "object" || detail === null || !("routeIds" in detail) || !("reloadAll" in detail) || !Array.isArray(detail.routeIds) || detail.routeIds.some((id) => typeof id !== "string") || typeof detail.reloadAll !== "boolean")
        return;
      for (const id of detail.routeIds)
        invalidRoutes.add(id);
      invalidShared ||= detail.reloadAll;
      this.pageCache.deleteMatching((page) => matchesInvalidRoute(new URL(page.url)), new RenderFault("development-dependency-removed", "A development source dependency was removed"));
      if (this.active && matchesInvalidRoute(new URL(this.active.url))) {
        const request = new options.window.CustomEvent("hesperia:dev-hard-reload", {
          cancelable: true,
          detail: { sourceRemoval: true }
        });
        if (options.window.dispatchEvent(request))
          options.window.location.reload();
      }
    };
    options.window.addEventListener("hesperia:dev-source-removal", sourceRemoval);
    this.listeners.add(() => options.window.removeEventListener("hesperia:dev-source-removal", sourceRemoval));
  }
  get url() {
    return this.active?.url ?? this.options.window.location.href;
  }
  get state() {
    if (this.active)
      return this.active.state;
    const entry = this.history.read();
    return entry ? entry.state : this.options.window.history.state;
  }
  async navigate(target, options) {
    return this.navigateCore(target, options);
  }
  navigateWithCommit(target, options, onCommit, reloadAdmission) {
    return this.navigateCore(target, options, undefined, reloadAdmission?.signal, new Set, undefined, (entry, readRenderFailure) => onCommit(browserHistoryEntry(entry), readRenderFailure ?? (() => {
      return;
    })), options.history === "none", reloadAdmission);
  }
  async navigateCore(target, options, historyOverride, externalSignal, redirectTrail = new Set, deferPresentation, onHistoryCommit, reload = false, reloadAdmission) {
    if (this.disposed)
      throw new RenderFault("disposed", "The router was disposed");
    this.restoreAfterCancellation = undefined;
    const revision = ++this.navigationRevision;
    const url = new URL(String(target), this.url);
    if (url.origin !== this.options.window.location.origin)
      throw new RenderFault("navigation-origin", "This router handles only same-origin navigation");
    if (!reload && !reloadAdmission && requiresDevelopmentReload(this.options.window, url)) {
      const detail = { sourceRemoval: true, target: url.href, history: options.history };
      const request = new this.options.window.CustomEvent("hesperia:dev-hard-reload", {
        cancelable: true,
        detail
      });
      if (this.options.window.dispatchEvent(request)) {
        if (url.href === this.options.window.location.href)
          this.options.window.location.reload();
        else
          this.options.window.location.assign(url.href);
      }
      if (detail.result)
        await detail.result.committed;
      return { status: "committed", url: url.href };
    }
    const override = historyOverride?.url === url.href ? historyOverride : undefined;
    const state = override ? override.state : Object.prototype.hasOwnProperty.call(options, "state") ? options.state : null;
    const history = { history: options.history, state: structuredClone(state) };
    this.pending?.abort(new RenderFault("navigation-superseded", "A newer navigation superseded this intent"));
    const controller = new AbortController;
    const abortFromExternal = externalSignal ? () => controller.abort(externalSignal.reason ?? new RenderFault("navigation-superseded", "Browser traversal superseded")) : undefined;
    if (externalSignal?.aborted)
      abortFromExternal?.();
    else
      externalSignal?.addEventListener("abort", abortFromExternal, { once: true });
    this.pending = controller;
    let prepared;
    let loadingPrepared;
    let loadingInstalled = false;
    let parkedOutgoing;
    let installed = false;
    let departureAdmitted = false;
    let candidateResources;
    let resolveCancelled;
    const cancellation = new Promise((resolve) => {
      resolveCancelled = resolve;
    });
    if (controller.signal.aborted)
      resolveCancelled();
    else
      controller.signal.addEventListener("abort", resolveCancelled, { once: true });
    const assertCurrent = () => {
      if (controller.signal.aborted || this.pending !== controller)
        throw controller.signal.reason;
    };
    const wait = async (value) => {
      const outcome = await Promise.race([
        Promise.resolve(value).then((value) => ({ value })),
        cancellation.then(() => ({ cancelled: true }))
      ]);
      if (!installed)
        assertCurrent();
      return outcome.value;
    };
    const present = (commit, readRenderFailure = () => {
      return;
    }) => {
      const guarded = () => {
        if (this.disposed || this.navigationRevision !== revision)
          return;
        commit();
      };
      if (deferPresentation)
        deferPresentation(guarded, readRenderFailure);
      else
        guarded();
    };
    try {
      if (reloadAdmission) {
        assertCurrent();
        const currentUrl = new URL(this.options.window.location.href);
        const contextParams = this.active?.params ?? snapshotParams({});
        const queryParams = readonlyQueryParams(currentUrl.search);
        const context = () => Object.freeze({
          url: new URL(currentUrl.href),
          params: contextParams,
          queryParams,
          signal: controller.signal
        });
        const checks = new Set;
        const collect = (owner) => {
          if (owner.state !== "mounted")
            return;
          for (const check of departures.get(owner) ?? [])
            checks.add(check);
          for (const child of owner.children)
            collect(child);
        };
        const reloadOwners = [
          ...reloadAdmission.applicationOwner ? [reloadAdmission.applicationOwner] : [],
          ...this.active?.prepared.owners ?? []
        ];
        for (const owner of reloadOwners)
          collect(owner);
        const outcomes = await wait(Promise.allSettled([...checks].map(async (check) => {
          const decision = await check(context());
          if (decision !== true && decision !== false)
            throw new RenderFault("navigation-departure", "A departure check must allow or veto");
          return decision;
        })));
        assertCurrent();
        const failure = outcomes.find((outcome) => outcome.status === "rejected");
        if (failure?.status === "rejected")
          throw failure.reason;
        if (outcomes.some((outcome) => outcome.status === "fulfilled" && !outcome.value))
          return { status: "denied", url: currentUrl.href };
        reloadAdmission.onAdmitted?.();
        departureAdmitted = true;
        return { status: "committed", url: currentUrl.href };
      }
      const interaction = this.presentation.begin();
      const destinationEntry = options.history === "none" ? override ? override.entry : this.history.read(url.href) : undefined;
      const activeUrl = this.active ? new URL(this.active.url) : undefined;
      const fragmentOnly = this.active !== undefined && activeUrl !== undefined && activeUrl.origin === url.origin && activeUrl.pathname === url.pathname && activeUrl.search === url.search && activeUrl.hash !== url.hash;
      const queryOnly = this.active !== undefined && activeUrl !== undefined && activeUrl.origin === url.origin && activeUrl.pathname === url.pathname && activeUrl.search !== url.search && activeUrl.hash === url.hash;
      const activeAlias = reload ? undefined : (destinationEntry && destinationEntry.url === url.href && this.active?.keys.has(destinationEntry.id) && new URL(this.active.url).pathname === url.pathname ? this.active : undefined) ?? (!destinationEntry && (fragmentOnly || queryOnly) ? this.active : undefined);
      if (activeAlias && (destinationEntry || fragmentOnly || queryOnly)) {
        const previousEntry = activeAlias.entry;
        if (previousEntry)
          this.presentationSnapshots.set(previousEntry.id, this.presentation.capture());
        const params = activeAlias.params;
        const querySnapshot = readonlyQueryParams(url.search);
        const context = () => Object.freeze({
          url: new URL(url.href),
          params,
          queryParams: querySnapshot,
          signal: controller.signal
        });
        for (const guard of activeAlias.candidate.guards ?? []) {
          const decision = await wait(guard(context()));
          if (decision === false)
            return { status: "denied", url: url.href };
          if (decision !== true) {
            if (!decision || typeof decision.redirect !== "string")
              throw new RenderFault("navigation-guard", "A guard must allow, deny, or return a redirect");
            const redirected = new URL(decision.redirect, url.href);
            if (redirected.origin !== url.origin)
              throw new RenderFault("navigation-origin", "A client route redirect must remain in this navigation domain");
            if (redirectTrail.has(url.href))
              throw new RenderFault("navigation-redirect-cycle", "Route guards formed a redirect cycle");
            redirectTrail.add(url.href);
            return this.navigateCore(redirected, (fragmentOnly || queryOnly) && options.history !== "none" ? { history: options.history, state: history.state } : { history: "none", state: activeAlias.state }, undefined, externalSignal, redirectTrail, deferPresentation, onHistoryCommit);
          }
        }
        activeAlias.query.update(url.search);
        const inPlace = fragmentOnly || queryOnly;
        const nextEntry = inPlace && options.history !== "none" ? this.createHistoryEntry(url.href, history.state, history.history) : destinationEntry;
        const appliedEntry = inPlace && options.history !== "none" ? this.applyHistory(history, nextEntry) : nextEntry;
        activeAlias.url = url.href;
        activeAlias.state = appliedEntry ? appliedEntry.state : history.state;
        activeAlias.entry = appliedEntry;
        if (appliedEntry)
          activeAlias.keys.add(appliedEntry.id);
        this.active = activeAlias;
        this.pending = undefined;
        const fragmentTarget = fragmentOnly && url.hash !== "" && deferPresentation === undefined;
        const terminalRoute = fragmentTarget ? { ...activeAlias.prepared, focusTarget: undefined, scroll: undefined } : activeAlias.prepared;
        const readRenderFailure = () => activeAlias.prepared.renderFailure;
        if (fragmentOnly || destinationEntry !== undefined)
          present(() => this.presentation.commit(terminalRoute, url.href, interaction, appliedEntry ? this.presentationSnapshots.get(appliedEntry.id) : undefined), readRenderFailure);
        if (appliedEntry) {
          this.notifyHistoryCommitted(appliedEntry, history.history, destinationEntry === undefined);
          onHistoryCommit?.(appliedEntry, readRenderFailure);
        }
        return { status: "committed", url: url.href };
      }
      const cached = destinationEntry && destinationEntry.url === url.href ? this.pageCache.get(destinationEntry.id) : undefined;
      if (cached) {
        const params = cached.params;
        const querySnapshot = readonlyQueryParams(url.search);
        const context = () => Object.freeze({
          url: new URL(url.href),
          params,
          queryParams: querySnapshot,
          signal: controller.signal
        });
        for (const guard of cached.candidate.guards ?? []) {
          const decision = await wait(guard(context()));
          if (decision === false)
            return { status: "denied", url: url.href };
          if (decision !== true) {
            if (!decision || typeof decision.redirect !== "string")
              throw new RenderFault("navigation-guard", "A guard must allow, deny, or return a redirect");
            const redirected = new URL(decision.redirect, url.href);
            if (redirected.origin !== url.origin)
              throw new RenderFault("navigation-origin", "A client route redirect must remain in this navigation domain");
            if (redirectTrail.has(url.href))
              throw new RenderFault("navigation-redirect-cycle", "Route guards formed a redirect cycle");
            redirectTrail.add(url.href);
            return this.navigateCore(redirected, { history: "none", state: cached.state }, undefined, externalSignal, redirectTrail, deferPresentation, onHistoryCommit);
          }
        }
        const checks = new Set;
        const collect = (owner) => {
          for (const check of departures.get(owner) ?? [])
            checks.add(check);
          for (const child of owner.children)
            collect(child);
        };
        const currentOwners = this.active?.prepared.owners ?? [];
        const restoredOwners = new Set(cached.prepared.owners);
        for (const owner of currentOwners) {
          if (!restoredOwners.has(owner))
            collect(owner);
        }
        const permitted = await wait(new Promise((resolve, reject) => {
          let remaining = checks.size;
          if (!remaining)
            resolve(true);
          for (const check of checks) {
            Promise.resolve().then(() => check(context())).then((decision) => {
              if (decision === false)
                resolve(false);
              else if (decision !== true)
                reject(new RenderFault("navigation-departure", "A departure check must allow or veto"));
              else if (--remaining === 0)
                resolve(true);
            }, reject);
          }
        }));
        if (!permitted)
          return { status: "denied", url: url.href };
        await wait(cached.prepared.prepareRestore?.(controller.signal));
        const previous = this.active;
        const previousSnapshot = previous?.entry ? this.presentation.capture() : undefined;
        let parkedPrevious = false;
        if (previous && previous !== cached) {
          parkedPrevious = previous.prepared.park !== undefined && previous.prepared.restore !== undefined;
          if (parkedPrevious) {
            const shared = new Set(previous.prepared.owners.filter((owner) => cached.prepared.owners.includes(owner)));
            previous.prepared.park?.(shared);
          }
        }
        try {
          cached.prepared.restore?.(new Set(previous?.prepared.owners ?? []));
        } catch (error) {
          if (parkedPrevious) {
            try {
              previous.prepared.restore?.();
            } catch (rollbackError) {
              throw new AggregateError([error, rollbackError], "The cached route failed to restore and the outgoing route could not be restored");
            }
          }
          throw error;
        }
        this.pageCache.release(cached);
        if (previous?.entry && previousSnapshot)
          this.presentationSnapshots.set(previous.entry.id, previousSnapshot);
        if (previous && previous !== cached) {
          const preserve = this.pageCache.limit > 0 && parkedPrevious && previous.prepared.park !== undefined && previous.prepared.restore !== undefined;
          if (!preserve) {
            previous.controller.abort(new RenderFault("navigation-replaced", "The route was replaced"));
            previous.prepared.dispose(previous.controller.signal.reason);
          }
          if (preserve && previous.entry) {
            this.pageCache.add(previous.entry.id, previous);
            for (const key of previous.keys)
              this.pageCache.alias(key, previous);
          }
        }
        cached.query.update(url.search);
        cached.url = url.href;
        cached.state = destinationEntry.state;
        cached.entry = destinationEntry;
        this.active = cached;
        this.pending = undefined;
        present(() => this.presentation.commit(cached.prepared, url.href, interaction, this.presentationSnapshots.get(destinationEntry.id)), () => cached.prepared.renderFailure);
        return { status: "committed", url: url.href };
      }
      const redirects = redirectTrail;
      let selected = url.href;
      let candidate;
      let params;
      let context;
      while (true) {
        if (redirects.has(selected))
          throw new RenderFault("navigation-redirect-cycle", "Route guards formed a redirect cycle");
        redirects.add(selected);
        candidate = await wait(this.options.resolve(new URL(selected), controller.signal));
        candidateResources = candidate;
        await wait(candidate.preload?.(controller.signal));
        params = snapshotParams(candidate.params);
        const query = readonlyQueryParams(new URL(selected).search);
        context = () => Object.freeze({
          url: new URL(selected),
          params,
          queryParams: query,
          signal: controller.signal
        });
        let redirected;
        const guards = [...candidate.guards ?? []];
        for (const guard of guards) {
          const decision = await wait(guard(context()));
          if (decision === false)
            return { status: "denied", url: selected };
          if (decision === true)
            continue;
          if (!decision || typeof decision.redirect !== "string")
            throw new RenderFault("navigation-guard", "A guard must allow, deny, or return a redirect");
          const next = new URL(decision.redirect, selected);
          if (next.origin !== url.origin)
            throw new RenderFault("navigation-origin", "A client route redirect must remain in this navigation domain");
          redirected = next.href;
          break;
        }
        if (!redirected)
          break;
        candidate.release?.();
        candidateResources = undefined;
        selected = redirected;
      }
      const checks = new Set;
      const collect = (owner) => {
        for (const check of departures.get(owner) ?? [])
          checks.add(check);
        for (const child of owner.children)
          collect(child);
      };
      for (const owner of candidate.departingOwners ?? this.active?.prepared.owners ?? [])
        collect(owner);
      const permitted = await wait(new Promise((resolve, reject) => {
        let remaining = checks.size;
        if (!remaining)
          resolve(true);
        for (const check of checks) {
          Promise.resolve().then(() => check(context())).then((decision) => {
            if (decision === false)
              resolve(false);
            else if (decision !== true)
              reject(new RenderFault("navigation-departure", "A departure check must allow or veto"));
            else if (--remaining === 0)
              resolve(true);
          }, reject);
        }
      }));
      if (!permitted)
        return { status: "denied", url: selected };
      const outgoingSnapshot = this.active ? this.presentation.capture() : undefined;
      let queryOwners = [];
      const query = createQueryParams(new URL(selected).search, controller.signal, () => queryOwners.some((owner) => owner.state === "cleaning"));
      if (candidate.prepareLoading) {
        loadingPrepared = await wait(Promise.resolve(candidate.prepareLoading(Object.freeze({ params, queryParams: query.read, signal: controller.signal }))));
        const outgoing = this.active;
        parkedOutgoing = outgoing;
        const shared = outgoing ? new Set(outgoing.prepared.owners.filter((owner) => loadingPrepared.owners.includes(owner))) : undefined;
        outgoing?.prepared.park?.(shared);
        try {
          loadingPrepared.install(outgoing ? { preserving: shared } : undefined);
          loadingInstalled = true;
        } catch (error) {
          outgoing?.prepared.restore?.();
          throw error;
        }
      }
      const preparation = Promise.resolve(candidate.prepare(Object.freeze({ params, queryParams: query.read, signal: controller.signal })));
      preparation.then((result) => {
        queryOwners = result.owners;
        if (controller.signal.aborted)
          result.dispose(controller.signal.reason);
      }, () => {
        return;
      });
      prepared = await wait(preparation);
      assertCurrent();
      const committed = prepared;
      if (committed.focusTarget)
        this.options.window.document.querySelector(committed.focusTarget);
      const previous = this.active;
      const destinationOverride = override && selected === url.href ? override : undefined;
      const committedEntry = destinationOverride ? destinationOverride.entry : this.createHistoryEntry(selected, history.state, history.history);
      const replacingCurrent = (history.history === "replace" || reload) && previous?.entry !== undefined && committedEntry?.id === previous.entry.id;
      const retainedPreviousKeys = previous ? [...previous.keys].filter((key) => !replacingCurrent || key !== committedEntry?.id) : [];
      if (replacingCurrent && previous && committedEntry)
        previous.keys.delete(committedEntry.id);
      const preservePrevious = this.pageCache.limit > 0 && previous?.entry !== undefined && previous.prepared.park !== undefined && previous.prepared.restore !== undefined && retainedPreviousKeys.length > 0;
      if (previous?.entry && outgoingSnapshot)
        this.presentationSnapshots.set(previous.entry.id, outgoingSnapshot);
      if (preservePrevious && previous) {
        parkedOutgoing = previous;
        previous.prepared.park?.(new Set(previous.prepared.owners.filter((owner) => committed.owners.includes(owner))));
      }
      await wait(committed.prepareInstall?.(controller.signal));
      committed.install(preservePrevious && previous ? {
        preserving: new Set(previous.prepared.owners.filter((owner) => committed.owners.includes(owner))),
        disposePrevious: loadingInstalled
      } : undefined);
      installed = true;
      parkedOutgoing = undefined;
      const nextActive = {
        url: selected,
        controller,
        prepared: committed,
        query,
        state: committedEntry ? committedEntry.state : destinationOverride ? destinationOverride.state : history.state,
        entry: committedEntry,
        candidate,
        params,
        keys: new Set(committedEntry ? [committedEntry.id] : []),
        park: () => committed.park?.(),
        restore: () => committed.restore?.(),
        dispose: (reason) => {
          controller.abort(reason);
          committed.dispose(reason);
        }
      };
      this.active = nextActive;
      this.pending = undefined;
      let cleanupError;
      if (previous) {
        if (preservePrevious && previous.entry) {
          try {
            const [first, ...aliases] = retainedPreviousKeys;
            this.pageCache.add(first, previous);
            for (const key of aliases)
              this.pageCache.alias(key, previous);
          } catch (error) {
            cleanupError = error;
          }
        } else {
          previous.controller.abort(new RenderFault("navigation-replaced", "The route was replaced"));
          try {
            previous.prepared.dispose(previous.controller.signal.reason, new Set(committed.owners));
          } catch (error) {
            cleanupError = error;
          }
        }
      }
      const appliedEntry = destinationOverride ? committedEntry : this.applyHistory(history, committedEntry);
      if (appliedEntry && this.active) {
        this.active.entry = appliedEntry;
        this.active.state = appliedEntry.state;
      }
      const restoringHistory = destinationOverride !== undefined || options.history === "none" && this.options.window.location.href === selected;
      const restoration = restoringHistory && committedEntry ? this.presentationSnapshots.get(committedEntry.id) : undefined;
      const readRenderFailure = () => committed.renderFailure;
      present(() => this.presentation.commit(committed, selected, interaction, restoration), readRenderFailure);
      if (appliedEntry) {
        this.notifyHistoryCommitted(appliedEntry, history.history, destinationOverride === undefined);
        onHistoryCommit?.(appliedEntry, readRenderFailure);
      }
      if (cleanupError !== undefined)
        throw cleanupError;
      return { status: "committed", url: selected };
    } catch (error) {
      if (controller.signal.aborted && !installed)
        return { status: "cancelled", url: url.href };
      throw error;
    } finally {
      const shouldRestoreAfterCancellation = this.restoreAfterCancellation === controller;
      const stillCurrent = !this.disposed && (shouldRestoreAfterCancellation || this.pending === controller && this.navigationRevision === revision);
      if (shouldRestoreAfterCancellation)
        this.restoreAfterCancellation = undefined;
      controller.signal.removeEventListener("abort", resolveCancelled);
      if (abortFromExternal)
        externalSignal?.removeEventListener("abort", abortFromExternal);
      candidateResources?.release?.();
      if (this.pending === controller)
        this.pending = undefined;
      if (!installed && !departureAdmitted) {
        controller.abort(new RenderFault("navigation-cancelled", "The candidate did not commit"));
        prepared?.dispose(controller.signal.reason);
        if (loadingInstalled) {
          loadingPrepared?.dispose(controller.signal.reason);
        }
        if (stillCurrent)
          parkedOutgoing?.prepared.restore?.();
      }
    }
  }
  async navigateFromHistory(entry, signal) {
    if (signal.aborted)
      return { status: "cancelled", url: entry.url };
    const tracked = entry.history ?? this.history.read(entry.url, entry.state) ?? (entry.key.startsWith("hesperia-") ? this.history.read(entry.url) : undefined);
    const override = {
      url: entry.url,
      entry: tracked,
      state: tracked ? tracked.state : entry.state
    };
    let afterCommit;
    let readRenderFailure;
    try {
      const result = await this.navigateCore(entry.url, { history: "none", state: override.state }, override, signal, new Set, (commit, readFailure) => {
        afterCommit = commit;
        readRenderFailure = readFailure;
      });
      return { ...result, afterCommit, readRenderFailure };
    } catch (error) {
      if (signal.aborted)
        return { status: "cancelled", url: entry.url };
      throw error;
    }
  }
  async handleNavigationEvent(event, afterCommit) {
    const destination = event.destination;
    if (destination.url === null)
      return { status: "cancelled", url: this.options.window.location.href };
    const result = await this.navigateFromHistory({
      key: destination.key,
      index: destination.index,
      url: destination.url,
      state: destination.getState()
    }, event.signal);
    if (result.afterCommit)
      afterCommit(() => result.afterCommit?.(), result.readRenderFailure);
    return {
      status: result.status,
      url: result.url
    };
  }
  observeHistory(observer) {
    if (this.disposed)
      throw new RenderFault("disposed", "The router was disposed");
    this.historyObservers.add(observer);
    const remove = () => {
      this.historyObservers.delete(observer);
      this.listeners.delete(remove);
    };
    this.listeners.add(remove);
    return remove;
  }
  notifyHistoryCommitted(entry, disposition, reportRouteCommit = true) {
    const browserEntry = browserHistoryEntry(entry);
    this.historyNavigation?.notifyCommitted(browserEntry);
    if (reportRouteCommit)
      for (const observer of this.historyObservers)
        observer.entryCommitted(browserEntry, disposition);
  }
  installHistoryNavigation(mountPath = "/") {
    if (this.disposed)
      throw new RenderFault("disposed", "The router was disposed");
    if (this.historyNavigation)
      return () => this.historyNavigation?.dispose();
    const normalizedMount = normalizeMountPath(mountPath);
    const adapter = installBrowserHistory({
      window: this.options.window,
      canNavigate: (entry, event) => {
        const target = new URL(entry.url, this.options.window.location.href);
        if (requiresDevelopmentReload(this.options.window, target))
          return false;
        if (event.navigationType !== "traverse")
          return true;
        return target.origin === this.options.window.location.origin && isWithinMount(target.pathname, normalizedMount);
      },
      readEntry: (url) => {
        const entry = this.history.read(url);
        return entry ? browserHistoryEntry(entry) : undefined;
      },
      onTraverse: (entry, signal) => this.navigateFromHistory(entry, signal),
      onTraversalAccepted: (entry) => {
        for (const observer of this.historyObservers)
          observer.traversalAccepted(entry);
      },
      onCommit: (entry, result) => {
        this.historyNavigation?.notifyCommitted(entry);
        for (const observer of this.historyObservers)
          observer.traversalCommitted(entry, result?.readRenderFailure);
      },
      onTraversalRejected: (entry, error) => {
        for (const observer of this.historyObservers)
          observer.traversalRejected(entry, error);
      },
      onError: this.options.onError
    });
    this.historyNavigation = adapter;
    const remove = () => {
      if (this.historyNavigation === adapter) {
        this.historyNavigation = undefined;
        adapter.dispose();
      }
      this.listeners.delete(remove);
    };
    this.listeners.add(remove);
    return remove;
  }
  updateQuery(name, value, options) {
    if (!this.active || this.disposed)
      throw new RenderFault("navigation-inactive", "Query updates require an active route");
    this.navigationRevision++;
    this.restoreAfterCancellation = this.pending;
    this.pending?.abort(new RenderFault("navigation-superseded", "A query update superseded the pending navigation"));
    const url = new URL(this.active.url);
    url.searchParams.delete(name);
    if (typeof value === "string")
      url.searchParams.append(name, value);
    else if (value)
      for (const item of value)
        url.searchParams.append(name, item);
    const suppliedState = Object.prototype.hasOwnProperty.call(options, "state") ? options.state : null;
    if (this.active.entry)
      this.presentationSnapshots.set(this.active.entry.id, this.presentation.capture());
    const state = structuredClone(suppliedState);
    const entry = this.createHistoryEntry(url.href, state, options.history);
    this.applyHistory(options, entry);
    this.active.url = url.href;
    this.active.state = entry ? entry.state : state;
    this.active.entry = entry;
    if (entry)
      this.active.keys.add(entry.id);
    this.active.query.update(url.search);
    if (entry)
      this.notifyHistoryCommitted(entry, options.history);
  }
  listenToLinks(mountPath = "/") {
    if (this.disposed)
      throw new RenderFault("disposed", "The router was disposed");
    const normalizedMount = normalizeMountPath(mountPath);
    const document = this.options.window.document;
    const listener = (event) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;
      const anchor = event.composedPath().find((node) => typeof node === "object" && node !== null && ("nodeType" in node) && node.nodeType === 1 && ("localName" in node) && node.localName === "a");
      if (!anchor || !anchor.hasAttribute("href") || anchor.hasAttribute("download"))
        return;
      const target = anchor.getAttribute("target") ?? document.querySelector("base[target]")?.getAttribute("target");
      if (target && target.toLowerCase() !== "_self")
        return;
      let url;
      try {
        url = new URL(anchor.getAttribute("href"), anchor.baseURI);
      } catch {
        return;
      }
      if (url.origin !== this.options.window.location.origin || url.protocol !== "http:" && url.protocol !== "https:")
        return;
      if (!isWithinMount(url.pathname, normalizedMount))
        return;
      if (url.href === this.options.window.location.href && url.href.includes("#"))
        return;
      event.preventDefault();
      this.navigate(url, { history: "push" }).catch((error) => {
        if (this.options.onError)
          this.options.onError(error);
        else
          queueMicrotask(() => {
            throw error;
          });
      });
    };
    document.addEventListener("click", listener);
    const remove = () => {
      document.removeEventListener("click", listener);
      this.listeners.delete(remove);
    };
    this.listeners.add(remove);
    return remove;
  }
  cancel(reason = new RenderFault("navigation-cancelled", "Navigation cancelled")) {
    this.navigationRevision++;
    this.restoreAfterCancellation = this.pending;
    this.pending?.abort(reason);
  }
  dispose(reason = new RenderFault("disposed", "Router disposed")) {
    if (this.disposed)
      return;
    this.disposed = true;
    this.navigationRevision++;
    this.restoreAfterCancellation = undefined;
    for (const remove of this.listeners)
      remove();
    this.presentation.dispose();
    this.pending?.abort(reason);
    this.historyNavigation?.dispose();
    this.historyNavigation = undefined;
    this.presentationSnapshots.clear();
    this.active?.controller.abort(reason);
    const active = this.active;
    this.active = undefined;
    const cleanupErrors = [];
    try {
      try {
        active?.prepared.dispose(reason);
      } catch (error) {
        cleanupErrors.push(error);
      }
      try {
        this.pageCache.clear(reason);
      } catch (error) {
        cleanupErrors.push(error);
      }
    } finally {
      try {
        this.history.release();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length === 1)
      throw cleanupErrors[0];
    if (cleanupErrors.length > 1)
      throw new AggregateError(cleanupErrors, "Router disposal failed");
  }
  createHistoryEntry(url, state, disposition) {
    return this.history.create(url, state, disposition);
  }
  applyHistory(options, entry) {
    if (!entry)
      return;
    return this.history.apply(entry, options.history);
  }
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/filesystem.js
var emptyRoute = defineComponent(() => null);
var emptyNode = {};
function assertComponent(value, filename) {
  if (typeof value !== "function")
    throw new RenderFault("route-module", `Route module ${filename} must default-export a component`);
  return value;
}
async function loadComponent(module, signal, prepareModule) {
  if (signal.aborted)
    throw signal.reason;
  prepareModule?.(module.filename);
  const value = await module.load();
  if (signal.aborted)
    throw signal.reason;
  return assertComponent(value, module.filename);
}
function routeModules(match, definitions, errors, errorStyleKeys) {
  const modules = [];
  for (let index = 0;index < match.chain.length; index++) {
    const node = match.chain[index];
    const definition = definitions.get(node);
    const fallback = errors.get(node);
    if (definition && node.files.layout)
      modules.push({
        node,
        definition,
        error: fallback,
        ...errorStyleKeys.has(node.id) ? { errorStyleKey: errorStyleKeys.get(node.id) } : {}
      });
    else if (fallback)
      modules.push({
        node,
        definition: boundarySlot,
        error: fallback,
        ...errorStyleKeys.has(node.id) ? { errorStyleKey: errorStyleKeys.get(node.id) } : {}
      });
  }
  return modules;
}
function nearestModule(match, role) {
  for (let index = match.chain.length - 1;index >= 0; index--) {
    const module = match.chain[index].files[role];
    if (module)
      return module;
  }
  return;
}
async function loadGuard(module, signal, prepareModule) {
  if (signal.aborted)
    throw signal.reason;
  prepareModule?.(module.filename);
  const value = await module.load();
  if (signal.aborted)
    throw signal.reason;
  const guard = value && typeof value === "object" && "default" in value ? value.default : value;
  if (typeof guard !== "function")
    throw new RenderFault("route-guard", `Client guard ${module.filename} must default-export a function`);
  return guard;
}
function pageModule(node, definition) {
  return {
    node,
    definition,
    props: (inputs) => ({ params: inputs.params, queryParams: inputs.queryParams })
  };
}
function routeMatch(table, url, mountPath) {
  if (!isWithinMount(url.pathname, mountPath))
    return null;
  const manifest = table;
  const routeUrl = new URL(url.href);
  if (mountPath !== "/")
    routeUrl.pathname = routeUrl.pathname.slice(mountPath.length) || "/";
  const ordinary = matchRoute(manifest, routeUrl);
  if (ordinary)
    return { match: ordinary, notFound: false };
  const fallback = matchNotFound(manifest, routeUrl);
  return fallback ? { match: fallback, notFound: true } : null;
}
function createFilesystemRouter(window, runtime, host, table, configuration = resolveAppConfiguration({}), styleRuntime, mountPath = "/", prepareModule) {
  const normalizedMount = normalizeMountPath(mountPath);
  const resolve = async (url, signal) => {
    const selected = routeMatch(table, url, normalizedMount);
    if (!selected)
      return {
        params: Object.freeze({}),
        prepare: () => {
          throw new RenderFault("route-not-found", `No route matched ${url.pathname}`);
        }
      };
    const { match, notFound } = selected;
    const layoutDefinitions = new Map;
    await Promise.all(match.chain.map(async (node) => {
      if (!node.files.layout)
        return;
      layoutDefinitions.set(node, await loadComponent(node.files.layout, signal, prepareModule));
    }));
    const errorDefinitions = new Map;
    await Promise.all(match.chain.map(async (node) => {
      const module = node.files.error;
      if (module)
        errorDefinitions.set(node, await loadComponent(module, signal, prepareModule));
    }));
    const viewStyles = notFound ? match.leaf.viewStyles?.notFound : match.leaf.viewStyles?.page;
    const errorStyleKeys = new Map((viewStyles?.errors ?? []).map(({ boundaryNodeId }) => [boundaryNodeId, boundaryNodeId]));
    const layouts = routeModules(match, layoutDefinitions, errorDefinitions, errorStyleKeys);
    const guards = [];
    for (const node of match.chain) {
      if (node.files.guard)
        guards.push(await loadGuard(node.files.guard, signal, prepareModule));
    }
    const loading = nearestModule(match, "loading");
    const loadingDefinition = loading ? await loadComponent(loading, signal, prepareModule) : undefined;
    const loadingComposition = viewStyles?.loading;
    const styleRecords = new Map;
    let stylesPrepared = false;
    let stylePreloadFailed = false;
    let baseStylesReleased = false;
    const releaseStyleReference = (compositionId) => {
      const record = styleRecords.get(compositionId);
      if (!record)
        return;
      record.references--;
      if (record.references === 0) {
        record.lease.release();
        styleRecords.delete(compositionId);
      }
    };
    const releaseBaseStyles = () => {
      if (baseStylesReleased)
        return;
      baseStylesReleased = true;
      if (loadingComposition)
        releaseStyleReference(loadingComposition);
    };
    const ensureStyles = async (compositionId, nextSignal) => {
      if (!styleRuntime)
        throw new RenderFault("style-runtime", "Generated route CSS metadata requires a style runtime bound to the root shell");
      const head = runtime.context.document.head;
      const current = styleRecords.get(compositionId);
      if (current?.head === head)
        return current;
      const lease = await styleRuntime.prepareInstalledHead(compositionId, head, nextSignal);
      if (stylePreloadFailed || nextSignal?.aborted) {
        lease.release();
        throw nextSignal?.reason ?? new RenderFault("style-preload", "Stylesheet preparation was abandoned");
      }
      const record = {
        head,
        lease,
        references: current?.references ?? 0
      };
      styleRecords.set(compositionId, record);
      current?.lease.release();
      return record;
    };
    const createRouteStyles = async (defaultComposition, nextSignal) => {
      if (!viewStyles || !defaultComposition)
        return;
      if (defaultComposition === loadingComposition && !stylesPrepared)
        throw new RenderFault("style-preload", "Loading styles were not prepared before admission");
      const errors = new Map(viewStyles.errors.map(({ boundaryNodeId, compositionId }) => [
        boundaryNodeId,
        compositionId
      ]));
      const held = new Set;
      const retain = async (compositionId, signal = nextSignal) => {
        const record = await ensureStyles(compositionId, signal);
        if (held.has(compositionId))
          return;
        record.references++;
        held.add(compositionId);
      };
      await retain(defaultComposition);
      let released = false;
      const selectedComposition = (selection) => {
        if (selection === undefined)
          return defaultComposition;
        const composition = errors.get(selection);
        if (!composition)
          throw new RenderFault("style-composition", `No error stylesheet composition exists for route boundary ${selection}`);
        return composition;
      };
      return {
        async prepareRestore(selection, nextSignal) {
          if (released)
            throw new RenderFault("style-lease", "A released route style lease cannot restore");
          await retain(selectedComposition(selection), nextSignal);
        },
        activate(selection) {
          if (released)
            throw new RenderFault("style-lease", "A released route style lease cannot activate");
          const record = styleRecords.get(selectedComposition(selection));
          if (!record)
            throw new RenderFault("style-composition", `The selected route stylesheet composition ${selectedComposition(selection)} is unavailable`);
          record.lease.activate(runtime.owner);
        },
        release() {
          if (released)
            return;
          released = true;
          for (const compositionId of held)
            releaseStyleReference(compositionId);
        }
      };
    };
    const loadPage = () => {
      const module = notFound ? match.leaf.files.notFound : match.leaf.files.page;
      if (!module)
        throw new RenderFault("route-page", `Route ${match.leaf.pattern} has no page module`);
      return loadComponent(module, signal, prepareModule);
    };
    const makeRoute = async (inputs, page, defaultComposition) => {
      const styles = await createRouteStyles(defaultComposition, inputs.signal);
      let prepared;
      try {
        prepared = host.prepare({
          layouts,
          page,
          inputs,
          ...styles ? { styles } : {}
        });
        await prepared.ready;
        return prepared;
      } catch (error) {
        styles?.release();
        throw error;
      }
    };
    return {
      params: match.params,
      guards: Object.freeze(guards),
      departingOwners: host.departingOwners(layouts),
      preload: async (nextSignal) => {
        if (!viewStyles)
          return;
        if (!styleRuntime)
          throw new RenderFault("style-runtime", "Generated route CSS metadata requires a style runtime bound to the root shell");
        try {
          const head = runtime.context.document.head;
          const lease = await styleRuntime.prepareInstalledHead(viewStyles.loading, head, nextSignal);
          if (stylePreloadFailed || nextSignal.aborted) {
            lease.release();
            throw nextSignal.reason ?? new RenderFault("style-preload", "Stylesheet preparation was abandoned");
          }
          styleRecords.set(viewStyles.loading, { head, lease, references: 1 });
          stylesPrepared = true;
        } catch (error) {
          stylePreloadFailed = true;
          for (const record of styleRecords.values())
            record.lease.release();
          styleRecords.clear();
          baseStylesReleased = true;
          throw error;
        }
      },
      release: releaseBaseStyles,
      prepareLoading: async (inputs) => {
        let page;
        if (loading) {
          page = { node: match.leaf, definition: loadingDefinition };
        } else {
          runtime.context.warn(`Route ${match.leaf.pattern} has no +loading.tsx; the loading area is empty. Add a root loading skeleton for a visible transition.`);
          page = { node: emptyNode, definition: emptyRoute };
        }
        return makeRoute(inputs, page, viewStyles?.loading);
      },
      prepare: async (inputs) => makeRoute(inputs, {
        ...pageModule(match.leaf, await loadPage()),
        loading: loading ? await loadComponent(loading, signal, prepareModule) : emptyRoute
      }, viewStyles?.destination)
    };
  };
  const router = new Router({
    window,
    resolve,
    pageCacheSize: configuration.pageCacheSize,
    onError: runtime.context.onError
  });
  bindDevelopmentRouteMatcher(router, (url) => routeMatch(table, url, normalizedMount)?.match.leaf.id);
  return router;
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/navigation-api.js
var reservations = new WeakMap;
var devHardReloadEvent = "hesperia:dev-hard-reload";
function reserveNavigation(window, mountPath = "/") {
  if (reservations.has(window))
    throw new RenderFault("navigation-reserved", "This Window already has a routed Hesperia application starting or mounted");
  const normalizedMount = normalizeMountPath(mountPath);
  const reservation = new WindowNavigationReservation(window, normalizedMount);
  reservations.set(window, reservation);
  return reservation;
}
function domException(window, message, name) {
  const Constructor = window.DOMException;
  return Constructor ? new Constructor(message, name) : new DOMException(message, name);
}
function deferredResult() {
  let resolveCommitted;
  let rejectCommitted;
  let resolveFinished;
  let rejectFinished;
  const committed = new Promise((resolve, reject) => {
    resolveCommitted = resolve;
    rejectCommitted = reject;
  });
  const finished = new Promise((resolve, reject) => {
    resolveFinished = resolve;
    rejectFinished = reject;
  });
  committed.catch(() => {
    return;
  });
  finished.catch(() => {
    return;
  });
  return {
    value: { committed, finished },
    resolveCommitted,
    rejectCommitted,
    resolveFinished,
    rejectFinished
  };
}

class WindowNavigationReservation {
  window;
  mountPath;
  native;
  facade;
  nativeNavigation;
  fallbackTarget;
  fallbackRecords = new Map;
  nextFallbackEntryId = 0;
  fallbackCurrentKey;
  router;
  scheduler;
  applicationOwner;
  tracker;
  removeHistoryTrackerObserver;
  disposed = false;
  startup = true;
  historyAdapterOwnsTraversals = false;
  initialStarted;
  initialGate = new Promise((resolve) => {
    this.initialStarted = resolve;
  });
  latestStartup;
  pendingFallback;
  activeFallbackCall;
  activeFallbackController;
  fallbackTransition = null;
  fallbackActivation = null;
  pendingFallbackTraversal;
  removeRouterObserver;
  nativeNavigateListener;
  devHardReloadRequestListener;
  pendingDevHardReloads = new Map;
  pendingDocumentReload;
  constructor(window, mountPath) {
    this.window = window;
    this.mountPath = mountPath;
    this.native = supportsNativeNavigation(window);
    this.nativeNavigation = nativeNavigationFor(window);
    const EventTargetConstructor = window.EventTarget;
    this.fallbackTarget = EventTargetConstructor ? new EventTargetConstructor : new EventTarget;
    if (!this.native) {
      const initial = this.recordFallbackEntry({
        key: `hesperia-fallback-${window.location.href}`,
        index: 0,
        url: window.location.href,
        state: window.history.state
      }, { current: true });
      const timing = window.performance.getEntriesByType("navigation")[0];
      this.fallbackActivation = {
        from: null,
        entry: initial.entry,
        navigationType: timing?.type === "reload" ? "reload" : timing?.type === "back_forward" ? "traverse" : "push"
      };
    }
    this.facade = this.createFacade();
    this.nativeNavigateListener = this.nativeNavigation ? (event) => this.handleNativeNavigate(event) : undefined;
    this.devHardReloadRequestListener = (event) => this.handleDevHardReloadRequest(event);
    this.window.addEventListener(devHardReloadEvent, this.devHardReloadRequestListener);
    if (this.nativeNavigation) {
      this.nativeNavigation.addEventListener("navigate", this.nativeNavigateListener);
    }
  }
  setHistoryTracker(tracker) {
    this.assertActive();
    this.removeHistoryTrackerObserver?.();
    this.tracker = tracker;
    const tracked = tracker.read();
    if (!this.native && tracked) {
      const current = this.fallbackCurrentKey ? this.fallbackRecords.get(this.fallbackCurrentKey) : undefined;
      if (current)
        this.fallbackRecords.delete(current.key);
      const initial = this.recordFallbackEntry({
        key: `hesperia-${tracked.trackerId}-${tracked.id}`,
        index: tracked.position,
        url: tracked.url,
        state: tracked.state
      }, { current: true, preserve: current, apiState: tracked.navigationState });
      initial.state = tracked.navigationState;
      if (this.fallbackActivation)
        this.fallbackActivation = { ...this.fallbackActivation, entry: initial.entry };
    }
    this.removeHistoryTrackerObserver = tracker.observeNativeWrites((entry, disposition) => {
      if (this.native || this.disposed)
        return;
      this.recordFallbackEntry({
        key: `hesperia-${entry.trackerId}-${entry.id}`,
        index: entry.position,
        url: entry.url,
        state: entry.state
      }, {
        current: true,
        prune: disposition === "push",
        notify: true,
        navigationType: disposition,
        apiState: entry.navigationState
      });
    });
  }
  attachRouter(router, scheduler, applicationOwner) {
    this.assertActive();
    this.router = router;
    this.scheduler = scheduler;
    this.applicationOwner = applicationOwner;
    this.removeRouterObserver?.();
    this.removeRouterObserver = router.observeHistory({
      entryCommitted: (entry, disposition) => {
        if (this.native)
          return;
        const type = this.activeFallbackCall?.navigationType;
        const tracked = this.tracker?.read(entry.url);
        this.recordFallbackEntry(entry, {
          current: true,
          prune: disposition === "push",
          notify: disposition !== "none" && type !== "reload",
          navigationType: type ?? (disposition === "none" ? undefined : disposition),
          apiState: this.activeFallbackCall ? this.activeFallbackCall.state : tracked?.navigationState
        });
      },
      traversalAccepted: (entry) => {
        if (this.native)
          return;
        const tracked = this.tracker?.read(entry.url);
        const record = this.recordFallbackEntry(entry, {
          current: true,
          notify: true,
          navigationType: "traverse",
          apiState: tracked?.navigationState
        });
        const pending = this.pendingFallbackTraversal;
        if (!pending)
          return;
        if (pending.signalController.signal.aborted)
          return;
        if (pending.key !== record.key) {
          this.pendingFallbackTraversal = undefined;
          pending.signalController.abort(this.abortError("Traversal reached a different history entry"));
          this.rejectFallback(pending.result, this.abortError("Traversal reached a different history entry"));
          return;
        }
        pending.accepted = true;
        pending.result.resolveCommitted(record.entry);
        pending.markCommitted();
      },
      traversalCommitted: (entry, readRenderFailure) => {
        if (this.native)
          return;
        const tracked = this.tracker?.read(entry.url);
        const record = this.recordFallbackEntry(entry, {
          current: true,
          apiState: tracked?.navigationState
        });
        const pending = this.pendingFallbackTraversal;
        if (!pending || pending.key !== record.key)
          return;
        this.pendingFallbackTraversal = undefined;
        (async () => {
          try {
            for (const handler of pending.afterCommit)
              await handler();
            await this.scheduler?.settled();
            if (pending.signalController.signal.aborted)
              return;
            const failure = readRenderFailure?.();
            if (failure) {
              pending.result.rejectFinished(failure.error);
              this.dispatchFallback("navigateerror", { error: failure.error });
              return;
            }
            pending.result.resolveFinished(record.entry);
            pending.markFinished();
            this.dispatchFallback("navigatesuccess", {});
          } catch (error) {
            pending.result.rejectFinished(error);
            this.dispatchFallback("navigateerror", { error });
          }
        })();
      },
      traversalRejected: (entry, error) => {
        if (this.native)
          return;
        const pending = this.pendingFallbackTraversal;
        if (!pending || entry && pending.key !== entry.key)
          return;
        this.pendingFallbackTraversal = undefined;
        pending.signalController.abort(error);
        if (pending.accepted)
          pending.result.rejectFinished(error);
        else
          this.rejectFallback(pending.result, error);
        this.dispatchFallback("navigateerror", { error });
      }
    });
  }
  historyAdapterInstalled() {
    this.assertActive();
    this.historyAdapterOwnsTraversals = true;
  }
  async beginInitialNavigation(initial) {
    this.assertActive();
    this.latestStartup = initial;
    initial.catch(() => {
      return;
    });
    this.initialStarted();
    const queued = this.pendingFallback;
    this.pendingFallback = undefined;
    if (queued)
      this.latestStartup = this.runFallback(queued);
    while (this.startup) {
      const current = this.latestStartup;
      if (!current)
        break;
      await current;
      await Promise.resolve();
      if (this.latestStartup === current)
        break;
    }
    this.startup = false;
  }
  release(reason = domException(this.window, "The routed application was disposed", "AbortError")) {
    if (this.disposed)
      return;
    this.disposed = true;
    this.nativeNavigation?.removeEventListener("navigate", this.nativeNavigateListener);
    if (this.devHardReloadRequestListener)
      this.window.removeEventListener(devHardReloadEvent, this.devHardReloadRequestListener);
    this.pendingDevHardReloads.clear();
    const pendingReload = this.pendingDocumentReload;
    if (pendingReload) {
      this.pendingDocumentReload = undefined;
      pendingReload.controller.abort(reason);
      this.rejectFallback(pendingReload.result, reason);
    }
    this.removeRouterObserver?.();
    this.removeRouterObserver = undefined;
    this.removeHistoryTrackerObserver?.();
    this.removeHistoryTrackerObserver = undefined;
    this.router?.cancel(reason);
    if (this.pendingFallback)
      this.rejectFallback(this.pendingFallback.result, reason);
    this.pendingFallback = undefined;
    this.activeFallbackController?.abort(reason);
    if (this.activeFallbackCall)
      this.rejectFallback(this.activeFallbackCall.result, reason);
    this.activeFallbackCall = undefined;
    this.activeFallbackController = undefined;
    if (this.pendingFallbackTraversal)
      this.rejectFallback(this.pendingFallbackTraversal.result, reason);
    this.pendingFallbackTraversal?.signalController.abort(reason);
    this.pendingFallbackTraversal = undefined;
    if (reservations.get(this.window) === this)
      reservations.delete(this.window);
  }
  assertActive() {
    if (this.disposed)
      throw new RenderFault("navigation-inactive", "The routed application was disposed");
  }
  resolve(target) {
    return resolveNavigationTarget(target, this.window.location.href, this.mountPath);
  }
  createFacade() {
    const target = this.nativeNavigation ?? this.fallbackTarget;
    const facade = new Proxy(target, {
      get: (current, property) => {
        this.assertActive();
        if (property === "href")
          return (destination) => browserHref(this.resolve(destination), this.window.location.href);
        if (property === "navigate")
          return (destination, options) => this.navigate(destination, options);
        if (property === "reload")
          return (options) => this.reloadDocument(options);
        if (!this.nativeNavigation)
          return this.fallbackProperty(property);
        if (property === "back" || property === "forward" || property === "traverseTo") {
          const method = Reflect.get(current, property, current);
          return typeof method === "function" ? (...args) => {
            this.cancelPendingDocumentReload(this.abortError("A newer navigation superseded reload admission"));
            return Reflect.apply(method, current, args);
          } : method;
        }
        const value = Reflect.get(current, property, current);
        if (property === "onnavigate" || property === "onnavigatesuccess" || property === "onnavigateerror" || property === "oncurrententrychange")
          return value;
        return typeof value === "function" ? value.bind(current) : value;
      },
      set: (current, property, value) => {
        this.assertActive();
        if (!this.nativeNavigation)
          return this.setFallbackProperty(property, value);
        return Reflect.set(current, property, value, current);
      },
      has: (current, property) => property === "href" || !this.nativeNavigation && [
        "addEventListener",
        "removeEventListener",
        "dispatchEvent",
        "navigate",
        "reload",
        "entries",
        "currentEntry",
        "updateCurrentEntry",
        "transition",
        "activation",
        "canGoBack",
        "canGoForward",
        "back",
        "forward",
        "traverseTo",
        "onnavigate",
        "onnavigatesuccess",
        "onnavigateerror",
        "oncurrententrychange"
      ].includes(property) || Reflect.has(current, property)
    });
    return facade;
  }
  fallbackProperty(property) {
    if (property === "addEventListener")
      return this.fallbackTarget.addEventListener.bind(this.fallbackTarget);
    if (property === "removeEventListener")
      return this.fallbackTarget.removeEventListener.bind(this.fallbackTarget);
    if (property === "dispatchEvent")
      return this.fallbackTarget.dispatchEvent.bind(this.fallbackTarget);
    if (property === "entries")
      return () => this.fallbackEntries();
    if (property === "currentEntry")
      return this.fallbackCurrentEntry();
    if (property === "canGoBack")
      return this.fallbackCanGo(-1);
    if (property === "canGoForward")
      return this.fallbackCanGo(1);
    if (property === "transition")
      return this.fallbackTransition;
    if (property === "activation")
      return this.fallbackActivation;
    if (property === "reload")
      return (options) => this.reloadDocument(options);
    if (property === "back")
      return (options) => this.traverseFallback(-1, options);
    if (property === "forward")
      return (options) => this.traverseFallback(1, options);
    if (property === "traverseTo")
      return (key, options) => this.traverseToFallback(key, options);
    if (property === "updateCurrentEntry")
      return (options) => this.updateFallbackState(options.state);
    if (property === "onnavigate" || property === "onnavigatesuccess" || property === "onnavigateerror" || property === "oncurrententrychange")
      return this[`handler:${property.slice(2)}`] ?? null;
    return;
  }
  setFallbackProperty(property, value) {
    if (property === "onnavigate" || property === "onnavigatesuccess" || property === "onnavigateerror" || property === "oncurrententrychange") {
      const type = property.slice(2);
      const previous = this[`handler:${type}`];
      if (previous)
        this.fallbackTarget.removeEventListener(type, previous);
      if (typeof value === "function") {
        const listener = value;
        this[`handler:${type}`] = listener;
        this.fallbackTarget.addEventListener(type, listener);
      } else
        this[`handler:${type}`] = null;
      return true;
    }
    return false;
  }
  nativeResult(target, options) {
    if (requiresDevelopmentReload(this.window, target))
      return this.reloadDocument(options, {
        target,
        history: options?.history === "replace" ? "replace" : "push"
      });
    const native = this.nativeNavigation;
    if (!native)
      throw new RenderFault("navigation-inactive", "Native Navigation is unavailable");
    const result = native.navigate(target.href, options);
    return result;
  }
  navigateDocument(target, options) {
    const result = deferredResult();
    try {
      const location = this.window.location;
      if (options?.history === "replace")
        location.replace(target.href);
      else
        location.assign(target.href);
    } catch (error) {
      this.rejectFallback(result, error);
    }
    return result.value;
  }
  navigate(target, options) {
    this.assertActive();
    const url = this.resolve(target);
    this.cancelPendingDocumentReload(this.abortError("A newer navigation superseded reload admission"));
    if (this.nativeNavigation)
      return this.nativeResult(url, options);
    if (url.origin !== this.window.location.origin || !isWithinMount(url.pathname, this.mountPath))
      return this.navigateDocument(url, options);
    if (requiresDevelopmentReload(this.window, url))
      return this.reloadDocument(options, {
        target: url,
        history: options?.history === "replace" ? "replace" : "push"
      });
    const history = options?.history === "replace" ? "replace" : "push";
    let state;
    try {
      state = options && "state" in options ? structuredClone(options.state) : undefined;
    } catch (error) {
      const result = deferredResult();
      this.rejectFallback(result, error);
      return result.value;
    }
    const result = deferredResult();
    const call = {
      target: url,
      history,
      navigationType: history,
      state,
      info: options?.info,
      result
    };
    if (!this.router || this.startup) {
      if (this.pendingFallback)
        this.rejectFallback(this.pendingFallback.result, this.abortError("A newer navigation superseded this intent"));
      this.pendingFallback = call;
      return result.value;
    }
    this.runFallback(call);
    return result.value;
  }
  reloadDocument(options, destination) {
    this.assertActive();
    const result = deferredResult();
    const controller = new AbortController;
    const pending = { controller, result };
    let state;
    let stateProvided = false;
    let info;
    let infoProvided = false;
    try {
      stateProvided = options != null && "state" in options;
      if (stateProvided)
        state = structuredClone(options.state);
      infoProvided = options != null && "info" in options;
      if (infoProvided)
        info = options.info;
    } catch (error) {
      this.rejectFallback(result, error);
      return result.value;
    }
    const nativeOptions = stateProvided || infoProvided ? {
      ...stateProvided ? { state } : {},
      ...infoProvided ? { info } : {}
    } : undefined;
    this.cancelPendingDocumentReload(this.abortError("A newer reload superseded this request"));
    this.pendingDocumentReload = pending;
    this.runDocumentReload(pending, stateProvided, state, nativeOptions, destination);
    return result.value;
  }
  async runDocumentReload(pending, stateProvided, state, nativeOptions, destination) {
    try {
      await this.waitForDocumentReloadStartup(pending);
      if (this.pendingDocumentReload !== pending)
        return;
      const router = this.router;
      if (!router)
        throw this.abortError("The routed application is not ready to reload");
      const admission = await router.navigateWithCommit(this.window.location.href, { history: "none", state: stateProvided ? state : undefined }, () => {
        return;
      }, {
        applicationOwner: this.applicationOwner,
        signal: pending.controller.signal,
        onAdmitted: () => {
          if (this.pendingDocumentReload !== pending)
            throw this.abortError("Document reload admission was superseded");
          this.pendingDocumentReload = undefined;
          if (destination) {
            if (destination.history === "replace")
              this.window.location.replace(destination.target.href);
            else
              this.window.location.assign(destination.target.href);
            return;
          }
          if (this.nativeNavigation) {
            const nativeResult = this.nativeNavigation.reload(nativeOptions);
            nativeResult.committed.then(pending.result.resolveCommitted, pending.result.rejectCommitted);
            nativeResult.finished.then(pending.result.resolveFinished, pending.result.rejectFinished);
            return;
          }
          if (stateProvided) {
            const updated = this.tracker?.updateNavigationState(state);
            const current = this.fallbackCurrentKey ? this.fallbackRecords.get(this.fallbackCurrentKey) : undefined;
            if (current)
              current.state = updated?.navigationState ?? state;
          }
          this.window.location.reload();
        }
      });
      if (admission.status !== "committed")
        throw this.abortError("Document reload was denied or superseded");
    } catch (error) {
      if (this.pendingDocumentReload === pending)
        this.pendingDocumentReload = undefined;
      this.rejectFallback(pending.result, error);
    }
  }
  async waitForDocumentReloadStartup(pending) {
    const wait = async (promise) => {
      if (pending.controller.signal.aborted)
        throw pending.controller.signal.reason;
      let removeAbort;
      try {
        return await Promise.race([
          Promise.resolve(promise),
          new Promise((_, reject) => {
            const abort = () => reject(pending.controller.signal.reason);
            pending.controller.signal.addEventListener("abort", abort, { once: true });
            removeAbort = () => pending.controller.signal.removeEventListener("abort", abort);
          })
        ]);
      } finally {
        removeAbort?.();
      }
    };
    await wait(this.initialGate);
    while (this.startup) {
      const current = this.latestStartup;
      if (!current)
        break;
      await wait(current);
      await Promise.resolve();
      if (this.latestStartup === current)
        break;
    }
  }
  cancelPendingDocumentReload(reason) {
    const pending = this.pendingDocumentReload;
    if (!pending)
      return;
    this.pendingDocumentReload = undefined;
    pending.controller.abort(reason);
    this.rejectFallback(pending.result, reason);
  }
  async runFallback(call) {
    const router = this.router;
    if (!router)
      return;
    if (this.activeFallbackCall && this.activeFallbackCall !== call) {
      const reason = this.abortError("A newer navigation superseded this intent");
      this.activeFallbackController?.abort(reason);
      this.rejectFallback(this.activeFallbackCall.result, reason);
    }
    if (this.pendingFallbackTraversal) {
      const reason = this.abortError("A newer navigation superseded this traversal");
      this.pendingFallbackTraversal.signalController.abort(reason);
      this.rejectFallback(this.pendingFallbackTraversal.result, reason);
      this.pendingFallbackTraversal = undefined;
    }
    const signalController = new AbortController;
    this.activeFallbackCall = call;
    this.activeFallbackController = signalController;
    const issued = this.createFallbackNavigateEvent(call.target, call.navigationType, call.state, call.info, signalController.signal);
    if (issued.event.defaultPrevented) {
      signalController.abort(this.abortError("Navigation was prevented"));
      this.rejectFallback(call.result, this.abortError("Navigation was prevented"));
      if (this.activeFallbackCall === call) {
        this.activeFallbackCall = undefined;
        this.activeFallbackController = undefined;
      }
      return;
    }
    this.beginFallbackTransition(() => issued.event.navigationType, issued.event.destination, call.result.value);
    try {
      const precommitController = {
        redirect: (url, options) => issued.redirect(url, options),
        addHandler: (handler) => {
          issued.afterCommit.push(handler);
        }
      };
      for (const handler of issued.beforeCommit)
        await handler(precommitController);
      if (signalController.signal.aborted)
        throw signalController.signal.reason;
      const redirected = issued.resolved;
      call.target = redirected.target;
      call.navigationType = redirected.navigationType;
      call.history = redirected.navigationType === "reload" ? "none" : redirected.navigationType;
      call.state = redirected.state;
      call.info = redirected.info;
      if (this.tracker && call.navigationType !== "reload" && call.target.href === this.window.location.href && call.target.href.includes("#")) {
        const prepared = this.tracker.create(call.target.href, null, call.history);
        if (!prepared)
          throw new RenderFault("history-entry", "The unchanged fragment has no tracked entry");
        this.tracker.apply(prepared, call.history);
        const updated = this.tracker.updateNavigationState(call.state);
        const tracked = updated ?? this.tracker.read(call.target.href);
        const record = tracked ? this.recordFallbackEntry({
          key: `hesperia-${tracked.trackerId}-${tracked.id}`,
          index: tracked.position,
          url: tracked.url,
          state: tracked.state
        }, {
          current: true,
          prune: call.history === "push",
          apiState: tracked.navigationState
        }) : this.fallbackRecordForUrl(call.target.href, call.state);
        record.state = tracked ? tracked.navigationState : call.state;
        const entry = record.entry;
        call.committedEntry = entry;
        call.result.resolveCommitted(entry);
        issued.markCommitted();
        for (const handler of issued.afterCommit)
          await handler();
        await this.scheduler?.settled();
        if (signalController.signal.aborted)
          throw signalController.signal.reason;
        call.result.resolveFinished(entry);
        issued.markFinished();
        this.dispatchFallback("navigatesuccess", {});
        return { status: "committed", url: call.target.href };
      }
      const result = await router.navigateWithCommit(call.target, { history: call.history, state: null }, (entry, readRenderFailure) => {
        this.tracker?.updateNavigationState(call.state);
        call.committedEntry = this.fallbackRecords.get(entry.key)?.entry;
        call.readRenderFailure = readRenderFailure;
      });
      if (result.status !== "committed") {
        this.rejectFallback(call.result, this.abortError("Navigation was denied or superseded"));
        this.dispatchFallback("navigateerror", {
          error: this.abortError("Navigation was denied or superseded")
        });
        return result;
      }
      if (signalController.signal.aborted)
        throw signalController.signal.reason;
      const tracked = this.tracker?.read(result.url);
      const record = tracked ? this.recordFallbackEntry({
        key: `hesperia-${tracked.trackerId}-${tracked.id}`,
        index: tracked.position,
        url: tracked.url,
        state: tracked.state
      }, { current: true, prune: true, apiState: tracked.navigationState }) : this.fallbackRecordForUrl(result.url, call.state);
      record.state = tracked ? tracked.navigationState : call.state;
      if (call.navigationType === "reload") {
        this.dispatchCurrentEntryChange("reload", record.entry);
      }
      const entry = record.entry;
      call.result.resolveCommitted(entry);
      issued.markCommitted();
      for (const handler of issued.afterCommit)
        await handler();
      await this.scheduler?.settled();
      const failure = call.readRenderFailure?.();
      if (failure) {
        call.result.rejectFinished(failure.error);
        this.dispatchFallback("navigateerror", { error: failure.error });
        return result;
      }
      call.result.resolveFinished(entry);
      issued.markFinished();
      this.dispatchFallback("navigatesuccess", {});
      return result;
    } catch (error) {
      signalController.abort(error);
      if (call.committedEntry) {
        call.result.resolveCommitted(call.committedEntry);
        call.result.rejectFinished(error);
      } else
        this.rejectFallback(call.result, error);
      this.dispatchFallback("navigateerror", { error });
      return;
    } finally {
      if (this.activeFallbackCall === call) {
        this.activeFallbackCall = undefined;
        this.activeFallbackController = undefined;
      }
    }
  }
  fallbackCurrentEntry() {
    const current = this.fallbackCurrentKey ? this.fallbackRecords.get(this.fallbackCurrentKey) : undefined;
    if (current)
      return current.entry;
    return this.fallbackRecordForUrl(this.window.location.href, this.window.history.state).entry;
  }
  fallbackEntries() {
    return [...this.fallbackRecords.values()].sort((left, right) => left.index - right.index).map(({ entry }) => entry);
  }
  fallbackCanGo(delta) {
    const current = this.fallbackCurrentKey ? this.fallbackRecords.get(this.fallbackCurrentKey) : undefined;
    if (!current)
      return false;
    return [...this.fallbackRecords.values()].some((entry) => delta < 0 ? entry.index < current.index : entry.index > current.index);
  }
  earlyFallbackError(message) {
    const result = deferredResult();
    this.rejectFallback(result, domException(this.window, message, "InvalidStateError"));
    return result.value;
  }
  traverseFallback(delta, options) {
    const current = this.fallbackCurrentKey ? this.fallbackRecords.get(this.fallbackCurrentKey) : undefined;
    if (!current)
      return this.earlyFallbackError("No current history entry exists");
    const target = [...this.fallbackRecords.values()].find((entry) => entry.index === current.index + delta);
    if (!target)
      return this.earlyFallbackError("No tracked history entry exists in that direction");
    this.cancelPendingDocumentReload(this.abortError("A newer traversal superseded reload admission"));
    const result = deferredResult();
    this.startFallbackTraversal(target, result, options);
    return result.value;
  }
  traverseToFallback(key, options) {
    const target = this.fallbackRecords.get(key);
    if (!target)
      return this.earlyFallbackError(`No NavigationHistoryEntry exists for key ${key}`);
    const current = this.fallbackCurrentKey ? this.fallbackRecords.get(this.fallbackCurrentKey) : undefined;
    if (!current)
      return this.earlyFallbackError("No current history entry exists");
    if (target.key === current.key) {
      const result = deferredResult();
      result.resolveCommitted(current.entry);
      result.resolveFinished(current.entry);
      return result.value;
    }
    this.cancelPendingDocumentReload(this.abortError("A newer traversal superseded reload admission"));
    const result = deferredResult();
    this.startFallbackTraversal(target, result, options);
    return result.value;
  }
  startFallbackTraversal(target, result, options) {
    if (!this.router || this.startup) {
      this.rejectFallback(result, this.abortError("Navigation is not ready"));
      return;
    }
    if (this.pendingFallbackTraversal) {
      this.pendingFallbackTraversal.signalController.abort(this.abortError("A newer traversal superseded this intent"));
      this.rejectFallback(this.pendingFallbackTraversal.result, this.abortError("A newer traversal superseded this intent"));
    }
    const signalController = new AbortController;
    const issued = this.createFallbackNavigateEvent(new URL(target.url), "traverse", target.state, options?.info, signalController.signal, target);
    if (issued.event.defaultPrevented) {
      signalController.abort(this.abortError("Navigation was prevented"));
      this.rejectFallback(result, this.abortError("Navigation was prevented"));
      return;
    }
    this.pendingFallbackTraversal = {
      key: target.key,
      result,
      signalController,
      afterCommit: issued.afterCommit,
      markCommitted: issued.markCommitted,
      markFinished: issued.markFinished,
      accepted: false
    };
    this.beginFallbackTransition(() => "traverse", issued.event.destination, result.value);
    const current = this.fallbackCurrentKey ? this.fallbackRecords.get(this.fallbackCurrentKey) : undefined;
    if (!current) {
      this.pendingFallbackTraversal = undefined;
      this.rejectFallback(result, domException(this.window, "No current history entry exists", "InvalidStateError"));
      return;
    }
    (async () => {
      const precommitController = {
        redirect: (url, redirectOptions) => issued.redirect(url, redirectOptions),
        addHandler: (handler) => {
          issued.afterCommit.push(handler);
        }
      };
      try {
        for (const handler of issued.beforeCommit)
          await handler(precommitController);
        if (this.pendingFallbackTraversal?.result !== result)
          return;
        this.window.history.go(target.index - current.index);
      } catch (error) {
        this.pendingFallbackTraversal = undefined;
        signalController.abort(error);
        this.rejectFallback(result, error);
      }
    })();
  }
  fallbackRecordForUrl(url, state) {
    const tracked = this.tracker?.read(url);
    if (tracked)
      return this.recordFallbackEntry({
        key: `hesperia-${tracked.trackerId}-${tracked.id}`,
        index: tracked.position,
        url: tracked.url,
        state: tracked.state
      }, { current: url === this.window.location.href, apiState: tracked.navigationState });
    const current = this.fallbackCurrentKey ? this.fallbackRecords.get(this.fallbackCurrentKey) : undefined;
    return this.recordFallbackEntry({
      key: `hesperia-fallback-${url}`,
      index: current?.index ?? 0,
      url,
      state
    }, { current: url === this.window.location.href });
  }
  recordFallbackEntry(entry, options = {}) {
    const previousCurrent = this.fallbackCurrentKey ? this.fallbackRecords.get(this.fallbackCurrentKey) : undefined;
    const existing = this.fallbackRecords.get(entry.key);
    const navigationType = options.navigationType ?? (previousCurrent?.key === entry.key ? "replace" : "push");
    const replaced = options.notify && navigationType === "replace" && existing === previousCurrent;
    let record = replaced ? undefined : existing ?? options.preserve;
    if (!record) {
      const backing = {
        key: entry.key,
        id: `hesperia-entry-${++this.nextFallbackEntryId}`,
        index: entry.index,
        url: entry.url,
        state: options.apiState,
        entry: undefined
      };
      const EventTargetConstructor = this.window.EventTarget;
      const entryTarget = EventTargetConstructor ? new EventTargetConstructor : new EventTarget;
      let ondispose = null;
      Object.defineProperties(entryTarget, {
        key: { get: () => backing.key },
        id: { get: () => backing.id },
        index: {
          get: () => this.fallbackRecords.get(backing.key) === backing ? backing.index : -1
        },
        url: { get: () => backing.url },
        sameDocument: { get: () => true },
        getState: { value: () => structuredClone(backing.state) },
        ondispose: {
          get: () => ondispose,
          set: (handler) => {
            if (ondispose)
              entryTarget.removeEventListener("dispose", ondispose);
            ondispose = typeof handler === "function" ? handler : null;
            if (ondispose)
              entryTarget.addEventListener("dispose", ondispose);
          }
        }
      });
      backing.entry = entryTarget;
      record = backing;
    }
    const disposed = [];
    if (options.prune && previousCurrent && entry.index > previousCurrent.index) {
      for (const [key, candidate] of this.fallbackRecords) {
        if (key !== entry.key && candidate.index >= entry.index) {
          this.fallbackRecords.delete(key);
          disposed.push(candidate);
        }
      }
    }
    if (replaced && previousCurrent)
      disposed.push(previousCurrent);
    const changed = options.notify && (replaced || previousCurrent !== record || navigationType === "reload");
    record.key = entry.key;
    record.index = entry.index;
    record.url = entry.url;
    if (Object.prototype.hasOwnProperty.call(options, "apiState"))
      record.state = options.apiState;
    this.fallbackRecords.set(record.key, record);
    if (options.current)
      this.fallbackCurrentKey = record.key;
    if (options.current && changed && previousCurrent) {
      this.dispatchCurrentEntryChange(navigationType, previousCurrent.entry);
      for (const old of disposed)
        old.entry.dispatchEvent(this.createEvent("dispose"));
    }
    return record;
  }
  updateFallbackState(state) {
    const cloned = structuredClone(state);
    const current = this.fallbackCurrentKey ? this.fallbackRecords.get(this.fallbackCurrentKey) : undefined;
    if (!current)
      throw new RenderFault("navigation-inactive", "No tracked current entry exists");
    current.state = this.tracker?.updateNavigationState(cloned)?.navigationState ?? cloned;
    this.dispatchCurrentEntryChange(null, current.entry);
  }
  dispatchCurrentEntryChange(navigationType, from) {
    const event = this.createEvent("currententrychange");
    Object.defineProperties(event, {
      navigationType: { value: navigationType, enumerable: true },
      from: { value: from, enumerable: true }
    });
    this.fallbackTarget.dispatchEvent(event);
  }
  abortError(message) {
    return domException(this.window, message, "AbortError");
  }
  rejectFallback(result, error) {
    result.rejectCommitted(error);
    result.rejectFinished(error);
  }
  dispatchFallback(type, detail) {
    const event = this.createEvent(type);
    if (detail !== null && typeof detail === "object")
      for (const [name, value] of Object.entries(detail))
        Object.defineProperty(event, name, { value, enumerable: true });
    this.fallbackTarget.dispatchEvent(event);
  }
  createEvent(type, init) {
    const EventConstructor = this.window.Event;
    return EventConstructor ? new EventConstructor(type, init) : new Event(type, init);
  }
  createFallbackNavigateEvent(target, navigationType, state, info, signal, destinationEntry) {
    const beforeCommit = [];
    const afterCommit = [];
    let resolvedTarget = target;
    let resolvedType = navigationType;
    let resolvedState = state;
    let resolvedInfo = info;
    const current = new URL(this.window.location.href);
    const hashChange = current.origin === target.origin && current.pathname === target.pathname && current.search === target.search && current.hash !== target.hash;
    const destination = {
      get url() {
        return resolvedTarget.href;
      },
      key: destinationEntry?.key ?? "",
      id: destinationEntry?.id ?? "",
      index: destinationEntry?.index ?? -1,
      sameDocument: navigationType === "traverse" || hashChange || current.href === target.href && target.href.includes("#"),
      getState: () => structuredClone(resolvedState)
    };
    const event = this.createEvent("navigate", { cancelable: true });
    let dispatching = true;
    let intercepted = false;
    let committed = false;
    let scrolled = false;
    let finished = false;
    let manualScroll = false;
    Object.defineProperties(event, {
      navigationType: { get: () => resolvedType, enumerable: true },
      destination: { value: destination, enumerable: true },
      canIntercept: { value: true, enumerable: true },
      userInitiated: { value: false, enumerable: true },
      hashChange: { value: hashChange, enumerable: true },
      signal: { value: signal, enumerable: true },
      formData: { value: null, enumerable: true },
      downloadRequest: { value: null, enumerable: true },
      info: { get: () => resolvedInfo, enumerable: true },
      hasUAVisualTransition: { value: false, enumerable: true },
      sourceElement: { value: null, enumerable: true },
      intercept: {
        value: (options = {}) => {
          if (!dispatching)
            throw domException(this.window, "Navigation interception has already started", "InvalidStateError");
          intercepted = true;
          if (options.scroll === "manual")
            manualScroll = true;
          else if (options.scroll === "after-transition")
            manualScroll = false;
          if (options.precommitHandler)
            beforeCommit.push(options.precommitHandler);
          if (options.handler)
            afterCommit.push(options.handler);
        }
      },
      scroll: {
        value: () => {
          if (!intercepted || !committed || scrolled || finished)
            throw domException(this.window, "Navigation cannot be scrolled now", "InvalidStateError");
          scrolled = true;
          if (resolvedType === "traverse" || resolvedType === "reload")
            return;
          if (resolvedTarget.hash) {
            const rawId = resolvedTarget.hash.slice(1);
            let id = rawId;
            try {
              id = decodeURIComponent(rawId);
            } catch {}
            const anchor = this.window.document.getElementById(id);
            if (anchor) {
              anchor.scrollIntoView();
              return;
            }
          }
          this.window.scrollTo(0, 0);
        }
      }
    });
    this.fallbackTarget.dispatchEvent(event);
    dispatching = false;
    return {
      event,
      beforeCommit,
      afterCommit,
      markCommitted: () => {
        committed = true;
      },
      markFinished: () => {
        finished = true;
        if (!manualScroll)
          scrolled = true;
      },
      redirect: (url, options) => {
        if (resolvedType !== "push" && resolvedType !== "replace")
          throw domException(this.window, "Only push and replace navigations can redirect", "InvalidStateError");
        resolvedTarget = this.resolve(url);
        if (options?.history === "push" || options?.history === "replace")
          resolvedType = options.history;
        if (options && Object.prototype.hasOwnProperty.call(options, "state"))
          resolvedState = structuredClone(options.state);
        if (options && Object.prototype.hasOwnProperty.call(options, "info"))
          resolvedInfo = options.info;
      },
      get resolved() {
        return {
          target: resolvedTarget,
          navigationType: resolvedType,
          state: resolvedState,
          info: resolvedInfo
        };
      }
    };
  }
  beginFallbackTransition(navigationType, destination, result) {
    const from = this.fallbackCurrentEntry();
    if (!from)
      return;
    const transition = {
      get navigationType() {
        return navigationType();
      },
      from,
      to: destination,
      committed: result.committed.then(() => {
        return;
      }),
      finished: result.finished.then(() => {
        return;
      })
    };
    transition.committed.catch(() => {
      return;
    });
    transition.finished.catch(() => {
      return;
    });
    this.fallbackTransition = transition;
    transition.finished.then(() => {
      if (this.fallbackTransition === transition)
        this.fallbackTransition = null;
    }, () => {
      if (this.fallbackTransition === transition)
        this.fallbackTransition = null;
    });
  }
  handleDevHardReloadRequest(event) {
    if (this.disposed)
      return;
    const detail = event.detail;
    if (detail?.sourceRemoval === true) {
      event.preventDefault();
      const target = typeof detail.target === "string" ? new URL(detail.target, this.window.location.href) : undefined;
      const result = this.reloadDocument(undefined, target && target.href !== this.window.location.href ? { target, history: detail.history === "replace" ? "replace" : "push" } : undefined);
      detail.result = result;
      result.committed.catch(() => {
        return;
      });
      result.finished.catch((error) => {
        if (typeof error === "object" && error !== null && "name" in error && error.name === "AbortError")
          return;
        const Constructor = this.window.CustomEvent;
        this.window.dispatchEvent(new Constructor("hesperia:warning", { detail: String(error) }));
      });
      return;
    }
    if (!this.nativeNavigation)
      return;
    const token = {};
    const request = { consumed: false };
    this.pendingDevHardReloads.set(token, request);
    try {
      const result = this.nativeNavigation.reload({ info: token });
      result.committed?.catch(() => this.pendingDevHardReloads.delete(token));
      result.finished?.catch(() => this.pendingDevHardReloads.delete(token));
    } catch {
      this.pendingDevHardReloads.delete(token);
      return;
    }
    if (!request.consumed) {
      this.pendingDevHardReloads.delete(token);
      return;
    }
    event.preventDefault();
  }
  handleNativeNavigate(event) {
    const destination = event.destination;
    if (event.navigationType !== "reload" && event.navigationType !== "traverse" && destination.sameDocument && !event.hashChange)
      return;
    this.cancelPendingDocumentReload(this.abortError("A browser navigation superseded reload admission"));
    const info = event.info;
    if (event.navigationType === "reload" && info !== null && typeof info === "object") {
      const request = this.pendingDevHardReloads.get(info);
      if (request) {
        this.pendingDevHardReloads.delete(info);
        request.consumed = true;
        return;
      }
    }
    if (event.navigationType === "reload")
      return;
    if (this.disposed || !event.canIntercept || destination.url === null)
      return;
    const target = new URL(destination.url);
    if (requiresDevelopmentReload(this.window, target)) {
      event.intercept({
        focusReset: "manual",
        scroll: "manual",
        precommitHandler: async () => {
          await this.initialGate;
          const router = this.router;
          if (!router)
            throw this.abortError("Application startup failed");
          const admission = await router.navigateWithCommit(this.window.location.href, { history: "none" }, () => {
            return;
          }, { applicationOwner: this.applicationOwner, signal: event.signal });
          if (admission.status !== "committed")
            throw this.abortError("Document reload was denied or superseded");
        },
        handler: () => {
          const result = this.nativeNavigation.reload();
          result.committed?.catch(() => {
            return;
          });
          result.finished?.catch((error) => {
            if (typeof error === "object" && error !== null && "name" in error && error.name === "AbortError")
              return;
            const Constructor = this.window.CustomEvent;
            this.window.dispatchEvent(new Constructor("hesperia:warning", { detail: String(error) }));
          });
        }
      });
      return;
    }
    if (target.origin !== this.window.location.origin || !isWithinMount(target.pathname, this.mountPath))
      return;
    if (event.navigationType === "traverse" && this.historyAdapterOwnsTraversals)
      return;
    let outcome;
    let presentation;
    let readRenderFailure;
    let running;
    const run = () => {
      if (running)
        return running;
      running = (async () => {
        await this.initialGate;
        const router = this.router;
        if (!router)
          throw this.abortError("Application startup failed");
        const work = router.handleNavigationEvent(event, (commit, readFailure) => {
          presentation = commit;
          readRenderFailure = readFailure;
        });
        if (this.startup)
          this.latestStartup = work;
        outcome = await work;
        if (outcome.status !== "committed")
          throw this.abortError("Navigation was denied or superseded");
      })();
      return running;
    };
    const complete = async () => {
      if (!outcome)
        await run();
      presentation?.();
      await this.scheduler?.settled();
      const failure = readRenderFailure?.();
      if (failure)
        throw failure.error;
    };
    try {
      const options = {
        focusReset: "manual",
        scroll: "manual",
        handler: complete
      };
      if (event.cancelable)
        options.precommitHandler = run;
      event.intercept(options);
    } catch (error) {
      const CustomEventConstructor = this.window.CustomEvent;
      if (CustomEventConstructor)
        this.window.dispatchEvent(new CustomEventConstructor("hesperia:navigation-error", { detail: error }));
    }
  }
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/application.js
async function bootstrapApplication(window, modules, options = {}) {
  const generatedAssets = readResolvedGeneratedAssets(options.generatedAssets);
  if (options.generatedAssets !== undefined && !generatedAssets)
    throw new RenderFault("generated-assets", "The browser startup received an invalid asset binding");
  const prepareModule = generatedAssets && options.modulePreloads ? browserModulePreparer(window, generatedAssets, options.modulePreloads) : undefined;
  const navigationReservation = reserveNavigation(window, options.mountPath);
  let history;
  let runtime;
  let router;
  try {
    history = installHistoryTracking(window);
    navigationReservation.setHistoryTracker(history);
    prepareModule?.("configuration");
    const configuration = resolveAppConfiguration(await modules.configuration());
    prepareModule?.("shell");
    prepareModule?.("routes");
    const [shell, table] = await Promise.all([modules.shell(), modules.routes()]);
    runtime = createRuntimeRoot(window.document);
    installRootProjectPolicy(runtime.owner, shell);
    const outlet = window.document.createDocumentFragment();
    const host = createRouteHost(runtime, outlet);
    const tree = prepareTree(runtime.owner, () => {
      const output = instantiateComponent(runtime.owner, prepareComponent(shell, { children: outlet })).output;
      if (output instanceof Promise) {
        output.catch(() => {
          return;
        });
        throw new RenderFault("document-shell", "The root HTML shell must render synchronously");
      }
      return output;
    });
    const styleBinding = internalStyleBindingFor(shell);
    if (styleBinding) {
      await installStyledDocument(tree, window.document, styleBinding.runtime, {
        entryId: styleBinding.entryId
      });
    } else
      tree.install(window.document);
    router = createFilesystemRouter(window, runtime, host, table, configuration, styleBinding?.runtime, navigationReservation.mountPath, prepareModule);
    navigationReservation.attachRouter(router, {
      settled: () => runtime.context.scheduler.settled()
    }, runtime.owner);
    const initialNavigation = router.navigate(window.location.href, { history: "replace" });
    await navigationReservation.beginInitialNavigation(initialNavigation);
    router.installHistoryNavigation(navigationReservation.mountPath);
    navigationReservation.historyAdapterInstalled();
    router.listenToLinks(navigationReservation.mountPath);
    const mountedRuntime = runtime;
    const mountedRouter = router;
    let disposal;
    let synchronousFailures = [];
    let reporterFailure;
    const beginDisposal = (reason, mode) => {
      if (disposal)
        return disposal;
      let resolve;
      let reject;
      disposal = new Promise((accept, fail) => {
        resolve = accept;
        reject = fail;
      });
      registerOwnerDisposalPromiseAlias(mountedRuntime.owner, disposal);
      if (mode === "sync")
        disposal.catch(() => {
          return;
        });
      let ownerRetirement;
      try {
        ownerRetirement = disposeOwnerWithAdmissionClose(mountedRuntime.owner, mode, reason, () => {
          for (const release of [
            () => navigationReservation.release(reason),
            () => mountedRouter.dispose(reason)
          ]) {
            try {
              release();
            } catch (cause) {
              synchronousFailures.push(cause);
            }
          }
        });
      } catch (cause) {
        if (mode === "sync") {
          reporterFailure = { cause };
          try {
            ownerRetirement = mountedRuntime.owner.dispose(reason);
          } catch (failure) {
            synchronousFailures.push(failure);
          }
        } else {
          synchronousFailures.push(cause);
        }
      }
      for (const release of [() => history?.release()]) {
        try {
          release();
        } catch (cause) {
          synchronousFailures.push(cause);
        }
      }
      Promise.allSettled(ownerRetirement ? [ownerRetirement] : []).then((outcomes) => {
        const failures = outcomes.flatMap((outcome) => {
          if (outcome.status === "fulfilled")
            return [];
          const cause = outcome.reason;
          return cause instanceof AggregateError && cause.message === "Component cleanup failed" ? [...cause.errors] : [cause];
        });
        failures.push(...synchronousFailures);
        if (failures.length)
          reject(new AggregateError(failures, "Application disposal failed"));
        else
          resolve();
      }, reject);
      return disposal;
    };
    return {
      dispose(reason) {
        return beginDisposal(reason, "join");
      },
      disposeSync(reason) {
        if (disposal)
          return;
        beginDisposal(reason, "sync");
        const failures = reporterFailure ? [reporterFailure.cause, ...synchronousFailures] : synchronousFailures;
        if (failures.length === 1)
          throw failures[0];
        if (failures.length > 1)
          throw new AggregateError(failures, "Application synchronous disposal failed");
      },
      settled: () => mountedRuntime.context.scheduler.settled()
    };
  } catch (error) {
    const failures = [];
    for (const release of [
      () => navigationReservation.release(error),
      () => router?.dispose(error),
      () => runtime?.owner.disposeSync(error),
      () => history?.release()
    ]) {
      try {
        release();
      } catch (cause) {
        failures.push(cause);
      }
    }
    if (failures.length)
      throw new AggregateError([error, ...failures], "Application startup and cleanup failed", {
        cause: error
      });
    throw error;
  }
}
function browserModulePreparer(window, deployment, imports) {
  const root = deployment.root.kind === "url" ? deployment.root.href : new URL(deployment.root.pathname, window.location.origin).href;
  const prepared = new Set;
  return (key) => {
    if (!Object.hasOwn(imports, key))
      return;
    const head = window.document.head;
    if (!head)
      return;
    for (const path of imports[key]) {
      if (prepared.has(path))
        continue;
      prepared.add(path);
      const link = window.document.createElement("link");
      link.rel = "modulepreload";
      link.crossOrigin = deployment.moduleCredentials;
      link.href = root + path.slice(1);
      head.append(link);
    }
  };
}
export { defineComponent, createInternalStyleRuntime, text, child, element, registerModuleImport, bootstrapApplication };

//# debugId=B2AEC2F0068C2EB064756E2164756E21
//# sourceMappingURL=main-ef2fwypq.js.map
