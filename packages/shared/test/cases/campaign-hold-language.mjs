// Synthetic campaign replies, independent of the frozen evaluation fixtures.
export const holdCases = [
  ["Jan 9 is held for the Example Act. Jan 16 is open.", ["2027-01-16"], []],
  ["Jan 9 is held for the Example Act, and Jan 16 is open.", ["2027-01-16"], []],
  ["Jan 9 and Jan 16 are both held for the Example Act.", [], []],
  ["Jan 9 is being held for a private party; can offer you Jan 16.", ["2027-01-16"], []],
  ["We're holding Jan 9 for the Example Act, but would you take Jan 16?", ["2027-01-16"], []],
  ["Jan 9 is penciled in for a different act.", [], []],
  ["The Example Act has a first hold on Jan 9.", [], []],
  ["Jan 9: 2nd hold for another act.", [], []],
  ["Jan 9 is tentatively booked, but Jan 16 is already booked.", [], []],
  ["Jan 9 is already booked; Jan 16 is open.", ["2027-01-16"], []],
  ["Jan 9 is already booked for you.", [], []],
  ["Jan 9 is held for you.", ["2027-01-09"], [{ date: "2027-01-09", position: null, challenged: false }]],
  ["Jan 9 is being held for you.", ["2027-01-09"], [{ date: "2027-01-09", position: null, challenged: false }]],
  ["May 8 is being held for you.", ["2027-05-08"], [{ date: "2027-05-08", position: null, challenged: false }]],
  ["We're holding it for you on Jan 9.", ["2027-01-09"], [{ date: "2027-01-09", position: null, challenged: false }]],
  ["Jan 9. We're holding it for the Example Act.", [], []],
  ["We penciled you in for Jan 9.", ["2027-01-09"], [{ date: "2027-01-09", position: null, challenged: false }]],
  ["Jan 9 is tentatively booked for you.", ["2027-01-09"], [{ date: "2027-01-09", position: null, challenged: false }]],
  ["You have a first hold on Jan 9 and you have a second hold on Jan 16.", ["2027-01-09", "2027-01-16"], [
    { date: "2027-01-09", position: 1, challenged: false }, { date: "2027-01-16", position: 2, challenged: false }
  ]],
  ["Jan 9: 1st hold for you. Jan 16: 2nd hold for you.", ["2027-01-09", "2027-01-16"], [
    { date: "2027-01-09", position: 1, challenged: false }, { date: "2027-01-16", position: 2, challenged: false }
  ]],
  ["Another act has first hold on Jan 9. You have 2nd hold on Jan 9.", ["2027-01-09"], [
    { date: "2027-01-09", position: 2, challenged: false }
  ]],
  ["Jan 9: 1st hold for another act, 2nd hold for you.", ["2027-01-09"], [
    { date: "2027-01-09", position: 2, challenged: false }
  ]],
  ["Another act has first hold and we can offer you second hold on Jan 9.", [], []],
  ["Jan 9 is under challenge; another act has the first hold.", [], []],
  ["You have first hold on Jan 9. Another act challenged your hold for Jan 9.", ["2027-01-09"], [
    { date: "2027-01-09", position: 1, challenged: true }
  ]],
  ["We can give you first hold on Jan 9 if you want it.", ["2027-01-09"], []],
  ["We can offer you Jan 9.", ["2027-01-09"], []],
  ["Would you take Jan 9?", ["2027-01-09"], []],
  ["Jan 9 is being held for another act, but Jan 16 pays $450.", ["2027-01-16"], []]
];
