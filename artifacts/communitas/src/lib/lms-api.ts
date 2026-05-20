import { getApiBaseUrl } from "./capacitor";
import { assertArray } from "./api-shape";

const TOKEN_KEY = "lns_auth_token";

async function request(path: string, options: RequestInit = {}) {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers: Record<string, string> = {
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (options.body) headers["Content-Type"] = "application/json";

  const res = await fetch(`${getApiBaseUrl()}api${path}`, { ...options, headers });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || "Request failed");
  return json.data;
}

async function requestList<T = any>(path: string, options: RequestInit = {}): Promise<T[]> {
  const data = await request(path, options);
  return assertArray<T>(data, path);
}

export const lmsApi = {
  getActiveCourseCount: (): Promise<{ count: number }> => request("/lms/courses/count"),
  listCourses: () => requestList("/lms/courses"),
  getCourse: (id: string) => request(`/lms/courses/${id}`),
  enroll: (courseId: string) => request(`/lms/courses/${courseId}/enroll`, { method: "POST" }),
  unenroll: (courseId: string) => request(`/lms/courses/${courseId}/unenroll`, { method: "POST" }),
  startLesson: (lessonId: string) => request(`/lms/lessons/${lessonId}/start`, { method: "POST" }),
  completeLesson: (lessonId: string) => request(`/lms/lessons/${lessonId}/complete`, { method: "POST" }),
  recordTime: (lessonId: string, seconds: number) =>
    request(`/lms/lessons/${lessonId}/time`, { method: "POST", body: JSON.stringify({ seconds }) }),
  getQuiz: (quizId: string) => request(`/lms/quizzes/${quizId}`),
  submitQuiz: (quizId: string, answers: Record<string, string>, startedAt: string) =>
    request(`/lms/quizzes/${quizId}/submit`, { method: "POST", body: JSON.stringify({ answers, startedAt }) }),
  listCertificates: () => requestList("/lms/certificates"),
  getCertificate: (enrollmentId: string) => request(`/lms/certificates/${enrollmentId}`),

  createCourse: (data: { name: string; description?: string; visibility?: string; releaseMode?: string; dripIntervalDays?: number }) =>
    request("/lms/manage/courses", { method: "POST", body: JSON.stringify(data) }),
  updateCourse: (id: string, data: Record<string, unknown>) =>
    request(`/lms/manage/courses/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteCourse: (id: string) => request(`/lms/manage/courses/${id}`, { method: "DELETE" }),
  addLesson: (courseId: string, data: { title: string; content?: string }) =>
    request(`/lms/manage/courses/${courseId}/lessons`, { method: "POST", body: JSON.stringify(data) }),
  updateLesson: (lessonId: string, data: Record<string, unknown>) =>
    request(`/lms/manage/lessons/${lessonId}`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteLesson: (lessonId: string) => request(`/lms/manage/lessons/${lessonId}`, { method: "DELETE" }),
  reorderLessons: (courseId: string, lessonIds: string[]) =>
    request(`/lms/manage/courses/${courseId}/reorder`, { method: "POST", body: JSON.stringify({ lessonIds }) }),
  getStudents: (courseId: string) => requestList(`/lms/manage/courses/${courseId}/students`),
  createQuiz: (data: { lessonId: string; title: string; passingScore?: number; maxAttempts?: number }) =>
    request("/lms/manage/quizzes", { method: "POST", body: JSON.stringify(data) }),
  updateQuiz: (quizId: string, data: Record<string, unknown>) =>
    request(`/lms/manage/quizzes/${quizId}`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteQuiz: (quizId: string) => request(`/lms/manage/quizzes/${quizId}`, { method: "DELETE" }),
  getQuestions: (quizId: string) => requestList(`/lms/manage/quizzes/${quizId}/questions`),
  addQuestion: (quizId: string, data: { type: string; question: string; options?: string[]; correctAnswer: string; points?: number; orderIndex: number }) =>
    request(`/lms/manage/quizzes/${quizId}/questions`, { method: "POST", body: JSON.stringify(data) }),
  updateQuestion: (questionId: string, data: Record<string, unknown>) =>
    request(`/lms/manage/questions/${questionId}`, { method: "PATCH", body: JSON.stringify(data) }),
  deleteQuestion: (questionId: string) => request(`/lms/manage/questions/${questionId}`, { method: "DELETE" }),
};
