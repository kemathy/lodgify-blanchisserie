export function raw(id, arrival, departure, { adults = 2, children = 0, infants = 0, status = 'Booked', property = 10 } = {}) {
  return {
    id,
    property_id: property,
    property_name: 'Gîte Test',
    arrival,
    departure,
    status,
    rooms: adults + children + infants
      ? [{ people: adults, guest_breakdown: { adults, children, infants } }]
      : [{}],
  };
}
