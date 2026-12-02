export const MOODS = [
  { score: 5, face: "😄", label: "Very good", color: "#22a34a" },
  { score: 4, face: "🙂", label: "Good", color: "#84c225" },
  { score: 3, face: "😐", label: "Okay", color: "#e8b923" },
  { score: 2, face: "🙁", label: "Bad", color: "#f08a24" },
  { score: 1, face: "😢", label: "Very bad", color: "#e0362c" },
];
export const moodOf = (score) => MOODS.find((m) => m.score === Number(score));
