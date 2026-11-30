export type Category = 'flight' | 'train' | 'bus' | 'hotel' | 'restaurant' | 'activity' | 'other'

export interface Trip {
  id: number
  name: string
  timezone: string
  created_at: string
}

export interface TripEvent {
  id: number
  trip_id: number
  document_id: number | null
  category: Category
  title: string
  start_at: string | null // 'YYYY-MM-DD' 或 'YYYY-MM-DDTHH:MM'（當地時間）
  end_at: string | null
  timezone: string | null
  end_timezone: string | null
  location: string | null
  booking_code: string | null
  booking_code_verified: boolean
  summary: string
  updated_at: string
}

export interface MenuItem {
  type: 'item'
  original_name: string
  translated_name: string
  category: string
  price: string | null
  tax: string | null
  description: string
  dietary: string[]
  is_recommended: boolean
}

export type MenuLine =
  | { type: 'rule'; text: string }
  | MenuItem
  | { type: 'suggestion'; text: string }
  | { type: 'done' }
  | { type: 'error'; message: string }
