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
var nativePromiseThen = Promise.prototype.then;
class RenderFault extends Error {
  kind;
  constructor(kind, message) {
    super(message);
    this.name = "RenderFault";
    this.kind = kind;
  }
}
var closeOwnerAdmission = Symbol("Owner.closeAdmission");
var ownerRetirementOperations = new WeakMap;
var ownerRetirementByPromise = new WeakMap;
var ownerRetirementByOwner = new WeakMap;
var ownerRetirementAliasesByOwner = new WeakMap;
var actualOwnerInstances = new WeakSet;
var resourceLifecycles = new WeakMap;

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/binding.js
var records = new WeakMap;
var endpoints = new WeakMap;
var elementObservers = new WeakMap;
var detachedDocumentElementBrands = new WeakMap;

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/data/feed.js
var lifecycles = new WeakMap;

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/project-policy.js
var definitionPolicies = new WeakMap;
var rootPolicies = new WeakMap;

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/components.js
var definitions = new WeakMap;
var dynamicValue = Symbol("hesperia.dynamic");
var componentValueAccessors = new WeakSet;
function defineComponent(factory, options = {}) {
  const definition = () => {
    throw new RenderFault("component-direct-call", "Components must be reached through JSX");
  };
  definitions.set(definition, { factory, options });
  return definition;
}

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/style.js
var physicalGroups = new WeakMap;
var physicalHeads = new WeakMap;
var entryMountBindings = new WeakMap;
var selectedRootRuntimes = new WeakMap;
// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/structure.js
var itemMarker = Symbol("hesperia.component-item");
var nativeDefinitions = new WeakMap;
// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/dom.js
var scalarTextContentWriters = new WeakMap;
var EMBEDDED_DOCUMENT_TAGS = new Set(["iframe", "embed", "object"]);
var EVENT_OPTION_NAMES = new Set(["capture", "once", "passive"]);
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
// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/data/protocol.js
var registrations = new WeakMap;
var freshQueries = new WeakMap;
// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/data/api.js
var adaptedApis = new WeakMap;
var adaptedApiGraphs = new WeakMap;
var ownerCaches = new WeakMap;
var adaptedNamespaces = new WeakMap;
// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/history.js
var windows = new WeakMap;
var historyStateGetters = new WeakMap;
var projectedHistory = new WeakSet;
var projectedPopStatePrototypes = new WeakSet;
var projectedPopStateWindows = new WeakSet;

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/runtime/async.js
var asyncBoundaryRecoveryRecords = new WeakMap;
var querySourcesByGraph = new WeakMap;
var activeQueryConsumers = new WeakMap;
var activeQueryGates = new WeakMap;

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/route-host.js
var boundarySlot = defineComponent((owner, props) => child(owner, props.children), { props: { children: { kind: "value", optional: false } } });

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/development.js
var matchers = new WeakMap;
var reloadChecks = new WeakMap;

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/navigation.js
var departures = new WeakMap;

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/filesystem.js
var emptyRoute = defineComponent(() => null);

// hesperia-resolved:/tmp/hesperia-v1-capture-neutral-r2/project/node_modules/hesperia/dist/routing/navigation-api.js
var reservations = new WeakMap;
// hesperia-route:hesperia-route-module:c120cbdeced30d9c:0
var guard = () => true;
var hesperia_route_module_c120cbdeced30d9c_0_default = guard;
export {
  hesperia_route_module_c120cbdeced30d9c_0_default as default
};

//# debugId=C12006178F3A2E5C64756E2164756E21

//# sourceMappingURL=guard-a5weq2wk.js.map
