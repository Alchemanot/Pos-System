// The menu for ordering screens: categories with their items and modifiers.

export async function get(db, venueId) { // venueId from the sign-in token
  const { rows } = await db.query( // one query for the whole menu
    `select c.id, c.name, -- category tab
            coalesce(json_agg(json_build_object( -- its items
                       'id', i.id, 'name', i.name, 'price_minor', i.price_minor, 'station', i.station, -- basics
                       'allergens', i.allergens, -- null = unknown: show "ask staff"
                       'sold_out', i.sold_out, -- 86 flag
                       'modifiers', (select coalesce(json_agg(json_build_object( -- optional extras
                                              'id', m.id, 'name', m.name, 'price_delta_minor', m.price_delta_minor)), '[]') -- name and price
                                       from menu_modifier m where m.menu_item_id = i.id)) -- of this item
                     order by i.name) filter (where i.id is not null), '[]') as items -- empty categories get []
       from menu_category c -- categories
       left join menu_item i on i.category_id = c.id and i.active -- active items only
      where c.venue_id = $1 -- this venue
      group by c.id -- one row per category
      order by c.sort_order`, // tab order
    [venueId], // parameter
  ); // end of query
  return rows; // the menu
}

// The guest menu: the venue's name and its menu, for the public QR page. Null when the venue does not exist.
export async function guest(db, venueId) { // venueId from the hub's VENUE_ID
  const { rows: [venue] } = await db.query('select name from venue where id = $1', [venueId]); // the venue's name for the page title
  return venue ? { venue: venue.name, menu: await get(db, venueId) } : null; // same menu the staff see, sold-out flags included
}
