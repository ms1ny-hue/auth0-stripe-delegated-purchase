export const MERCHANT='Demo Store';
export const LIMIT_CENTS=6000;
export const CATALOG=Object.freeze({
 'desk-lamp':Object.freeze({label:'Desk lamp',cents:3900,env:'STRIPE_PRICE_DESK_LAMP'}),
 'museum-pass':Object.freeze({label:'Museum pass',cents:2400,env:'STRIPE_PRICE_MUSEUM_PASS'}),
 'workshop-seat':Object.freeze({label:'Workshop seat',cents:2800,env:'STRIPE_PRICE_WORKSHOP_SEAT'}),
 'tool-reservation':Object.freeze({label:'Tool reservation',cents:4500,env:'STRIPE_PRICE_TOOL_RESERVATION'})
});
