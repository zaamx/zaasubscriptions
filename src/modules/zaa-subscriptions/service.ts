import { MedusaService } from "@medusajs/framework/utils"
import Subscription from "./models/subscription";
import SubscriptionItem from "./models/subscription-item";
import {
  CreateSubscriptionData,
  SubscriptionData,
  SubscriptionStatus,
  CreateSubscriptionItemData,
  SubscriptionItemInput
} from "./types";
import moment from "moment";

const RENEWAL_INTERVAL_WEEKS = 4

const alignToNextMonday = (date: moment.Moment | Date) => {
  const base = moment(date).startOf("day")
  const weekday = base.isoWeekday()

  if (weekday === 1) {
    return base
  }

  const daysUntilMonday = (8 - weekday) % 7 || 7

  return base.add(daysUntilMonday, "day")
}

const normalizeMetadata = (metadata?: unknown) => {
  if (metadata === null || typeof metadata === "undefined") {
    return {}
  }

  if (typeof metadata === "string") {
    try {
      const parsed = JSON.parse(metadata)
      return typeof parsed === "object" && parsed !== null ? parsed : { raw: metadata }
    } catch (error) {
      return { raw: metadata }
    }
  }

  if (typeof metadata === "object") {
    return metadata as Record<string, unknown>
  }

  return {}
}

class SubscriptionModuleService extends MedusaService({
  Subscription,
  SubscriptionItem,
}) {
  // @ts-ignore
  async createSubscriptions(
    data: CreateSubscriptionData | CreateSubscriptionData[]
  ): Promise<SubscriptionData[]> {
    const input = Array.isArray(data) ? data : [data]

    const subscriptions = await Promise.all(
      input.map(async (subscription) => {
        const subscriptionDate = subscription.subscription_date || new Date()
        const expirationDate = this.getExpirationDate({
          subscription_date: subscriptionDate,
          period: subscription.period
        })

        // Create the subscription first without items
        const subscriptionData = {
          ...subscription,
          subscription_date: subscriptionDate,
          last_order_date: subscriptionDate,
          next_order_date: this.getNextOrderDate({
            last_order_date: subscriptionDate,
            expiration_date: expirationDate
          }),
          expiration_date: expirationDate,
          metadata: normalizeMetadata(subscription.metadata)
        }

        // Remove items from the data as we'll handle them separately
        const { items, ...subscriptionWithoutItems } = subscriptionData

        const createdSubscription = await super.createSubscriptions([subscriptionWithoutItems])
        const subscriptionId = createdSubscription[0].id

        // If subscription items are provided, create them
        if (items && items.length > 0) {
          try {
            const subscriptionItems = await Promise.all(
              items.map(async (item) => {
                return await this.createSubscriptionItem({
                  subscription: subscriptionId,
                  variant_id: item.variant_id,
                  title: item.title,
                  quantity: item.quantity,
                  unit_price: item.unit_price,
                  metadata: normalizeMetadata(item.metadata)
                })
              })
            )
          } catch (error) {
            // If there's an error creating items, cancel the subscription
            await this.cancelSubscriptions(subscriptionId)
            throw error
          }
        }

        return createdSubscription[0]
      })
    )

    return subscriptions
  }

  async createSubscriptionItem(data: CreateSubscriptionItemData) {
    return await super.createSubscriptionItems({
      ...data,
      metadata: normalizeMetadata(data.metadata)
    })
  }

  async recordNewSubscriptionOrder(id: string): Promise<SubscriptionData> {
    const subscription = await this.retrieveSubscription(id)

    const orderDate = new Date()

    const metadata = normalizeMetadata(subscription.metadata)
    if (metadata.retry_count) {
      delete metadata.retry_count
    }

    const updated = await this.updateSubscriptions({
      id,
      last_order_date: orderDate,
      next_order_date: this.getNextOrderDate({
        last_order_date: orderDate,
        expiration_date: subscription.expiration_date,
      }),
      metadata
    })

    return Array.isArray(updated) ? updated[0] : updated
  }

  async expireSubscription(id: string | string[]): Promise<SubscriptionData[]> {
    const input = Array.isArray(id) ? id : [id]

    return await this.updateSubscriptions({
      selector: {
        id: input
      },
      data: {
        next_order_date: null,
        status: SubscriptionStatus.EXPIRED
      }
    })
  }

  async cancelSubscriptions(
    id: string | string[]): Promise<SubscriptionData[]> {
    const input = Array.isArray(id) ? id : [id]

    return await this.updateSubscriptions({
      selector: {
        id: input
      },
      data: {
        next_order_date: null,
        status: SubscriptionStatus.CANCELED
      }
    })
  }

  getNextOrderDate({
    last_order_date,
    expiration_date,
  }: {
    last_order_date: Date
    expiration_date: Date
  }): Date | null {
    const base = moment(last_order_date).add(RENEWAL_INTERVAL_WEEKS, "week")
    const nextMonday = alignToNextMonday(base)

    if (!expiration_date) {
      return nextMonday.toDate()
    }

    const expirationMomentDate = moment(expiration_date)

    return nextMonday.isAfter(expirationMomentDate)
      ? null
      : nextMonday.toDate()
  }

  getExpirationDate({
    subscription_date,
    period
  }: {
    subscription_date: Date,
    period: number
  }) {
    const cycles = Math.max(period || 0, 1)
    const base = moment(subscription_date).add(
      cycles * RENEWAL_INTERVAL_WEEKS,
      "week"
    )

    return alignToNextMonday(base).toDate()
  }

  async updateSubscription(
    id: string,
    data: Partial<Omit<SubscriptionData, "items">> & {
      items?: SubscriptionItemInput[]
    }
  ): Promise<SubscriptionData> {
    const currentSubscription = await this.getSubscription(id)

    const { items, ...rest } = data

    if (rest.interval || rest.period) {
      const expirationDate = this.getExpirationDate({
        subscription_date: currentSubscription.subscription_date,
        period: rest.period || currentSubscription.period
      })

      const nextOrderDate = this.getNextOrderDate({
        last_order_date: currentSubscription.last_order_date,
        expiration_date: expirationDate
      })

      rest.expiration_date = expirationDate
      rest.next_order_date = nextOrderDate
    }

    if (Array.isArray(items)) {
      await this.replaceSubscriptionItems(id, items)
    }

    const updatePayload = Object.fromEntries(
      Object.entries({
        ...rest,
        metadata: rest.metadata
      }).filter(([, value]) => typeof value !== "undefined")
    )

    if (updatePayload.metadata) {
      updatePayload.metadata = normalizeMetadata(updatePayload.metadata)
    }

    if (!updatePayload.metadata) {
      updatePayload.metadata = currentSubscription.metadata
    }

    if (!Object.keys(updatePayload).length) {
      return await this.getSubscription(id)
    }

    const updated = await this.updateSubscriptions({
      id,
      ...updatePayload
    })

    return Array.isArray(updated) ? updated[0] : updated
  }

  async replaceSubscriptionItems(
    subscriptionId: string,
    items: SubscriptionItemInput[]
  ): Promise<SubscriptionData> {
    // Delete existing items
    await this.removeSubscriptionItems(subscriptionId)

    // Create new items
    await Promise.all(
      items.map(async (item) => {
        await this.createSubscriptionItem({
          subscription: subscriptionId,
          variant_id: item.variant_id,
          title: item.title,
          quantity: item.quantity,
          unit_price: item.unit_price,
          metadata: normalizeMetadata(item.metadata)
        })
      })
    )

    return await this.getSubscription(subscriptionId)
  }

  async removeSubscriptionItems(
    subscriptionId: string
  ): Promise<void> {
    await super.deleteSubscriptionItems({
      subscription: subscriptionId
    })
  }

  async getSubscription(id: string): Promise<SubscriptionData> {
    return await this.retrieveSubscription(id, {
      relations: ["items"]
    })
  }

}

export default SubscriptionModuleService
