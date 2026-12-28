// @ts-check
/**
 * @typedef {"inapp" | "browser" | "webhook"} ChannelType
 */
/**
 * @typedef {Object} PriceCondition
 * @property {"price"} type
 * @property {"cross" | "level"} mode
 * @property {"above" | "below"} crossing
 * @property {number} threshold
 */
/**
 * @typedef {Object} PineCondition
 * @property {"pine"} type
 * @property {string} scriptId
 * @property {number} scriptVersion
 * @property {string} scriptHash
 * @property {Record<string, string | number | boolean>} inputs
 */
/**
 * @typedef {Object} AlertRule
 * @property {1} version
 * @property {string} name
 * @property {"price" | "pine"} kind
 * @property {"companion"} checker
 * @property {string} symbol
 * @property {string} interval
 * @property {"any" | "regular" | "extended"} session
 * @property {"intrabar" | "bar_close"} evaluation
 * @property {PriceCondition | PineCondition} condition
 * @property {"once" | "cooldown" | "every"} repeat
 * @property {number} cooldownMinutes
 * @property {{type: ChannelType, url?: string}} channel
 * @property {boolean} enabled
 */
/**
 * @typedef {Object} LeasedScript
 * @property {string} source
 * @property {string} hash
 * @property {number} version
 * @property {boolean} verified
 */
/**
 * @typedef {Object} LeasedAlert
 * @property {string} owner
 * @property {string} id
 * @property {number} revision
 * @property {string} name
 * @property {AlertRule | null} rule
 * @property {string | null} ruleError
 * @property {Record<string, unknown>} state
 * @property {number | null} lastCheck
 * @property {LeasedScript | null} script
 * @property {string | null} scriptError
 */
/**
 * @typedef {Object} TriggerCandidate
 * @property {number} occurredAt
 * @property {number | null} value
 * @property {string | null} message
 * @property {string} dedupeKey
 * @property {string} eventType
 * @property {Record<string, unknown> | null} payload
 */
/**
 * @typedef {Object} CheckResult
 * @property {string} owner
 * @property {string} alertId
 * @property {number} revision
 * @property {number} checkedAt
 * @property {"ok" | "error" | "no_data"} status
 * @property {number} [lastValue]
 * @property {number} [lastPrice]
 * @property {number} [lastBarTime]
 * @property {Record<string, unknown>} [state]
 * @property {TriggerCandidate[]} [triggers]
 * @property {string} [error]
 * @property {number} [nextCheckAt]
 */
/**
 * @typedef {Object} DeliveryEvent
 * @property {string} id
 * @property {number} occurredAt
 * @property {string} [status]
 * @property {string | null} [type]
 * @property {string | null} [message]
 * @property {number | null} [value]
 * @property {Record<string, unknown> | null} [payload]
 * @property {string | null} [dedupeKey]
 */
/**
 * @typedef {Object} DeliveryJob
 * @property {string} owner
 * @property {string} alertId
 * @property {string} eventId
 * @property {string} deliveryId
 * @property {AlertRule | null} rule
 * @property {DeliveryEvent} event
 */
export {};
