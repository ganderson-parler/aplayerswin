import { useState, useEffect, useRef } from "react";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { lmsApi } from "@/lib/lms-api";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { LessonContent as LessonContentView } from "@/components/lesson/LessonContent";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  BookOpen, CheckCircle2, Clock, Lock, Play, ArrowLeft, Loader2,
  Award, ChevronRight, Users, FileQuestion, Trophy, CircleCheck,
} from "lucide-react";
import { format } from "date-fns";
import { EmptyState } from "@/components/ui/empty-state";
import { ShareToChatButton } from "@/components/messaging/ShareToChatButton";

type Course = {
  id: string; name: string; description: string | null; createdAt: string;
  metadata: { releaseMode?: string } | null;
  lessonCount: number; enrollmentCount: number;
  enrollment: { id: string; status: string; progress: number; completedAt: string | null; createdAt: string } | null;
};

type Lesson = {
  id: string; title: string; content: string | null; isLocked: boolean;
  quizId: string | null;
  progress: { status: string; timeSpent: number; completedAt: string | null; completedVia: string | null } | null;
};

type Quiz = {
  id: string; title: string; passingScore: number; maxAttempts: number;
  questions: { id: string; type: string; question: string; options: string[] | null; points: number; orderIndex: number }[];
  attempts: { id: string; score: number; passed: boolean; completedAt: string }[];
  attemptsUsed: number; canAttempt: boolean;
};

type Certificate = {
  id: string; certificateNumber: string; issuedAt: string; courseName: string;
  enrollmentId: string;
};

type ViewMode = "catalog" | "course" | "lesson" | "quiz" | "certificates";

export default function CoursesPage() {
  const { toast } = useToast();
  const { user } = useAuth();
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<ViewMode>("catalog");
  const [selectedCourse, setSelectedCourse] = useState<(Course & { lessons: Lesson[] }) | null>(null);
  const [selectedLesson, setSelectedLesson] = useState<Lesson | null>(null);
  const [quiz, setQuiz] = useState<Quiz | null>(null);
  const [certificates, setCertificates] = useState<Certificate[]>([]);
  const [enrolling, setEnrolling] = useState(false);
  const [completing, setCompleting] = useState(false);

  const [quizAnswers, setQuizAnswers] = useState<Record<string, string>>({});
  const [submittingQuiz, setSubmittingQuiz] = useState(false);
  const [quizResult, setQuizResult] = useState<{ score: number; passed: boolean; earnedPoints: number; totalPoints: number } | null>(null);
  const quizStartTime = useRef<string>("");

  const [certDialogOpen, setCertDialogOpen] = useState(false);
  const [selectedCert, setSelectedCert] = useState<any>(null);

  const loadCourses = async () => {
    setLoading(true);
    try {
      setCourses(await lmsApi.listCourses());
    } catch {
      toast({ variant: "destructive", description: "Failed to load courses" });
    } finally {
      setLoading(false);
    }
  };

  const loadCourseDetail = async (courseId: string) => {
    try {
      const data = await lmsApi.getCourse(courseId);
      setSelectedCourse(data);
    } catch {
      toast({ variant: "destructive", description: "Failed to load course" });
    }
  };

  const loadCertificates = async () => {
    try {
      setCertificates(await lmsApi.listCertificates());
    } catch {
      toast({ variant: "destructive", description: "Failed to load certificates" });
    }
  };

  useEffect(() => { loadCourses(); }, []);

  const handleEnroll = async (courseId: string) => {
    setEnrolling(true);
    try {
      await lmsApi.enroll(courseId);
      toast({ description: "Successfully enrolled!" });
      await loadCourseDetail(courseId);
      loadCourses();
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    } finally {
      setEnrolling(false);
    }
  };

  const handleUnenroll = async (courseId: string) => {
    try {
      await lmsApi.unenroll(courseId);
      toast({ description: "Unenrolled from course" });
      setView("catalog");
      setSelectedCourse(null);
      loadCourses();
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    }
  };

  const openCourse = async (course: Course) => {
    await loadCourseDetail(course.id);
    setView("course");
  };

  const openLesson = async (lesson: Lesson) => {
    if (lesson.isLocked) return;
    setSelectedLesson(lesson);
    setView("lesson");

    if (!lesson.progress || lesson.progress.status === "not_started") {
      try { await lmsApi.startLesson(lesson.id); } catch {}
    }
  };

  const handleCompleteLesson = async () => {
    if (!selectedLesson || !selectedCourse) return;
    setCompleting(true);
    try {
      await lmsApi.completeLesson(selectedLesson.id);
      toast({ description: "Lesson completed!" });
      await loadCourseDetail(selectedCourse.id);
      setView("course");
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    } finally {
      setCompleting(false);
    }
  };

  const openQuiz = async (quizId: string) => {
    try {
      const data = await lmsApi.getQuiz(quizId);
      setQuiz(data);
      setQuizAnswers({});
      setQuizResult(null);
      quizStartTime.current = new Date().toISOString();
      setView("quiz");
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    }
  };

  const handleSubmitQuiz = async () => {
    if (!quiz) return;
    setSubmittingQuiz(true);
    try {
      const result = await lmsApi.submitQuiz(quiz.id, quizAnswers, quizStartTime.current);
      setQuizResult(result);
      toast({
        description: result.passed
          ? `Congratulations! You scored ${result.score}%!`
          : `You scored ${result.score}%. Passing score is ${quiz.passingScore}%.`,
      });
      if (selectedCourse) await loadCourseDetail(selectedCourse.id);
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    } finally {
      setSubmittingQuiz(false);
    }
  };

  const openCertificateDetail = async (cert: Certificate) => {
    try {
      const data = await lmsApi.getCertificate(cert.enrollmentId);
      setSelectedCert(data);
      setCertDialogOpen(true);
    } catch {
      toast({ variant: "destructive", description: "Failed to load certificate" });
    }
  };

  const goBack = () => {
    if (view === "quiz") { setView("course"); setQuiz(null); setQuizResult(null); return; }
    if (view === "lesson") { setView("course"); setSelectedLesson(null); return; }
    if (view === "course") { setView("catalog"); setSelectedCourse(null); loadCourses(); return; }
    if (view === "certificates") { setView("catalog"); return; }
  };

  if (loading && view === "catalog") {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {view !== "catalog" && (
        <Button variant="ghost" size="sm" className="gap-1 -ml-2" onClick={goBack}>
          <ArrowLeft className="w-4 h-4" /> Back
        </Button>
      )}

      {view === "catalog" && (
        <>
          <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
            <div>
              <h1 className="text-3xl font-serif font-bold text-foreground mb-2">Courses</h1>
              <p className="text-muted-foreground">Explore courses and level up your skills.</p>
            </div>
            <Button variant="outline" size="sm" className="gap-1" onClick={() => { loadCertificates(); setView("certificates"); }}>
              <Award className="w-4 h-4" /> My Certificates
            </Button>
          </header>

          {courses.length === 0 ? (
            <EmptyState
              icon={BookOpen}
              title="No courses available yet"
              description="New courses are on the way. Check back soon to start learning."
            />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {courses.map((course) => (
                <div
                  key={course.id}
                  className="bg-card border border-border rounded-xl overflow-hidden hover:border-primary/30 transition-colors cursor-pointer group"
                  onClick={() => openCourse(course)}
                >
                  <div className="h-2 bg-gradient-to-r from-primary/70 to-primary/30" />
                  <div className="p-5">
                    <h3 className="text-lg font-semibold text-foreground group-hover:text-primary transition-colors mb-1">
                      {course.name}
                    </h3>
                    {course.description && (
                      <p className="text-sm text-muted-foreground line-clamp-2 mb-3">{course.description}</p>
                    )}
                    <div className="flex items-center gap-3 text-xs text-muted-foreground mb-3">
                      <span className="flex items-center gap-1"><BookOpen className="w-3.5 h-3.5" /> {course.lessonCount} lessons</span>
                      <span className="flex items-center gap-1"><Users className="w-3.5 h-3.5" /> {course.enrollmentCount} enrolled</span>
                    </div>
                    {course.enrollment ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <Badge variant={course.enrollment.status === "completed" ? "default" : "secondary"} className="gap-1">
                            {course.enrollment.status === "completed" ? <CheckCircle2 className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                            {course.enrollment.status === "completed" ? "Completed" : "In Progress"}
                          </Badge>
                          <span className="text-muted-foreground">{Math.round(course.enrollment.progress)}%</span>
                        </div>
                        <Progress value={course.enrollment.progress} className="h-1.5" />
                      </div>
                    ) : (
                      <Button size="sm" className="w-full gap-1" variant="outline" onClick={(e) => { e.stopPropagation(); handleEnroll(course.id); }} disabled={enrolling}>
                        {enrolling ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
                        Enroll Now
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {view === "course" && selectedCourse && (
        <>
          <header>
            <div className="flex items-start justify-between gap-2">
              <h1 className="text-2xl font-serif font-bold text-foreground mb-1">{selectedCourse.name}</h1>
              <ShareToChatButton
                variant="text"
                label="Share course"
                shareRef={{
                  kind: "course",
                  id: selectedCourse.id,
                  snapshot: {
                    title: selectedCourse.name,
                    subtitle: `${selectedCourse.lessonCount} lessons`,
                    description: selectedCourse.description || undefined,
                  },
                }}
              />
            </div>
            {selectedCourse.description && (
              <p className="text-muted-foreground text-sm mb-2">{selectedCourse.description}</p>
            )}
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span>{selectedCourse.lessonCount} lessons</span>
              <span>{selectedCourse.enrollmentCount} enrolled</span>
              {selectedCourse.enrollment && (
                <Badge variant={selectedCourse.enrollment.status === "completed" ? "default" : "secondary"} className="gap-1">
                  {selectedCourse.enrollment.status === "completed" ? <CheckCircle2 className="w-3 h-3" /> : null}
                  {selectedCourse.enrollment.status === "completed" ? "Completed" : `${Math.round(selectedCourse.enrollment.progress)}% complete`}
                </Badge>
              )}
            </div>
          </header>

          {!selectedCourse.enrollment ? (
            <div className="bg-card border border-border rounded-xl p-6 text-center">
              <BookOpen className="w-10 h-10 text-primary mx-auto mb-3" />
              <h3 className="text-lg font-medium mb-2">Enroll to start learning</h3>
              <p className="text-muted-foreground text-sm mb-4">Track your progress and earn a certificate.</p>
              <Button onClick={() => handleEnroll(selectedCourse.id)} disabled={enrolling} className="gap-1">
                {enrolling ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                Enroll Now
              </Button>
            </div>
          ) : (
            <>
              {selectedCourse.enrollment.progress > 0 && selectedCourse.enrollment.status !== "completed" && (
                <div className="flex items-center gap-3">
                  <Progress value={selectedCourse.enrollment.progress} className="flex-1 h-2" />
                  <span className="text-sm font-medium text-muted-foreground w-12 text-right">
                    {Math.round(selectedCourse.enrollment.progress)}%
                  </span>
                </div>
              )}

              <div className="space-y-2">
                {selectedCourse.lessons.map((lesson, index) => (
                  <div
                    key={lesson.id}
                    className={`bg-card border rounded-lg p-4 flex items-center gap-3 transition-colors ${
                      lesson.isLocked
                        ? "border-border/50 opacity-60"
                        : "border-border hover:border-primary/30 cursor-pointer"
                    }`}
                    onClick={() => openLesson(lesson)}
                  >
                    <span className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-medium shrink-0 ${
                      lesson.progress?.status === "completed"
                        ? "bg-green-100 text-green-700"
                        : lesson.progress?.status === "in_progress"
                        ? "bg-primary/10 text-primary"
                        : "bg-muted text-muted-foreground"
                    }`}>
                      {lesson.progress?.status === "completed" ? (
                        <CircleCheck className="w-4 h-4" />
                      ) : lesson.isLocked ? (
                        <Lock className="w-3.5 h-3.5" />
                      ) : (
                        index + 1
                      )}
                    </span>
                    <div className="flex-1 min-w-0">
                      <h4 className={`font-medium truncate ${lesson.isLocked ? "text-muted-foreground" : "text-foreground"}`}>
                        {lesson.title}
                      </h4>
                      {lesson.progress?.timeSpent ? (
                        <p className="text-xs text-muted-foreground flex items-center gap-1">
                          <Clock className="w-3 h-3" /> {Math.round(lesson.progress.timeSpent / 60)} min spent
                        </p>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {lesson.quizId && lesson.progress?.status !== "completed" && !lesson.isLocked && (
                        <Badge variant="outline" className="gap-1 text-xs cursor-pointer" onClick={(e) => { e.stopPropagation(); openQuiz(lesson.quizId!); }}>
                          <FileQuestion className="w-3 h-3" /> Quiz
                        </Badge>
                      )}
                      {!lesson.isLocked && <ChevronRight className="w-4 h-4 text-muted-foreground" />}
                    </div>
                  </div>
                ))}
              </div>

              {selectedCourse.enrollment.status !== "completed" && (
                <div className="pt-2">
                  <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={() => handleUnenroll(selectedCourse.id)}>
                    Unenroll from course
                  </Button>
                </div>
              )}
            </>
          )}
        </>
      )}

      {view === "lesson" && selectedLesson && (
        <>
          <header>
            <h1 className="text-2xl font-serif font-bold text-foreground mb-2">{selectedLesson.title}</h1>
            {selectedLesson.progress?.status === "completed" && (
              <Badge variant="default" className="gap-1">
                <CheckCircle2 className="w-3 h-3" /> Completed
              </Badge>
            )}
          </header>

          <div className="bg-card border border-border rounded-xl p-6">
            {selectedLesson.content ? (
              <LessonContentView content={selectedLesson.content} />
            ) : (
              <p className="text-muted-foreground italic">No content for this lesson.</p>
            )}
          </div>

          <div className="flex items-center justify-between gap-4 pt-2">
            {selectedLesson.quizId && (
              <Button variant="outline" onClick={() => openQuiz(selectedLesson.quizId!)} className="gap-1">
                <FileQuestion className="w-4 h-4" /> Take Quiz
              </Button>
            )}
            {selectedLesson.progress?.status !== "completed" && (
              <Button onClick={handleCompleteLesson} disabled={completing} className="gap-1 ml-auto">
                {completing ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                Mark as Complete
              </Button>
            )}
          </div>
        </>
      )}

      {view === "quiz" && quiz && (
        <>
          <header>
            <h1 className="text-2xl font-serif font-bold text-foreground mb-1">{quiz.title}</h1>
            <div className="flex items-center gap-3 text-sm text-muted-foreground">
              <span>{quiz.questions.length} questions</span>
              <span>Passing: {quiz.passingScore}%</span>
              {quiz.maxAttempts > 0 && (
                <span>Attempts: {quiz.attemptsUsed}/{quiz.maxAttempts}</span>
              )}
            </div>
          </header>

          {quizResult ? (
            <div className={`bg-card border rounded-xl p-8 text-center ${quizResult.passed ? "border-green-300" : "border-orange-300"}`}>
              <div className={`w-16 h-16 rounded-full mx-auto mb-4 flex items-center justify-center ${quizResult.passed ? "bg-green-100" : "bg-orange-100"}`}>
                {quizResult.passed ? <Trophy className="w-8 h-8 text-green-600" /> : <FileQuestion className="w-8 h-8 text-orange-600" />}
              </div>
              <h2 className="text-2xl font-bold mb-2">{quizResult.score}%</h2>
              <p className={`text-lg font-medium mb-1 ${quizResult.passed ? "text-green-700" : "text-orange-700"}`}>
                {quizResult.passed ? "You Passed!" : "Not Quite"}
              </p>
              <p className="text-sm text-muted-foreground mb-4">
                {quizResult.earnedPoints}/{quizResult.totalPoints} points earned
              </p>
              <div className="flex gap-2 justify-center">
                <Button variant="outline" onClick={goBack}>Back to Course</Button>
                {!quizResult.passed && quiz.canAttempt && (
                  <Button onClick={() => { setQuizResult(null); setQuizAnswers({}); quizStartTime.current = new Date().toISOString(); }}>
                    Try Again
                  </Button>
                )}
              </div>
            </div>
          ) : !quiz.canAttempt ? (
            <div className="bg-card border border-border rounded-xl p-8 text-center">
              <p className="text-lg font-medium text-foreground mb-2">Maximum attempts reached</p>
              <p className="text-sm text-muted-foreground mb-4">You've used all {quiz.maxAttempts} attempts for this quiz.</p>
              {quiz.attempts.length > 0 && (
                <p className="text-sm">Best score: {Math.max(...quiz.attempts.map(a => a.score))}%</p>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {quiz.questions.map((q, i) => (
                <div key={q.id} className="bg-card border border-border rounded-lg p-5">
                  <div className="flex items-center gap-2 mb-3">
                    <span className="w-6 h-6 rounded-full bg-primary/10 text-primary flex items-center justify-center text-xs font-medium">
                      {i + 1}
                    </span>
                    <Badge variant="outline" className="text-xs">{q.points} pt{q.points !== 1 ? "s" : ""}</Badge>
                  </div>
                  <p className="font-medium text-foreground mb-3">{q.question}</p>

                  {q.type === "short_answer" ? (
                    <Textarea
                      placeholder="Your answer..."
                      value={quizAnswers[q.id] || ""}
                      onChange={(e) => setQuizAnswers({ ...quizAnswers, [q.id]: e.target.value })}
                      rows={2}
                    />
                  ) : (
                    <div className="space-y-2">
                      {(q.options as string[] || []).map((opt) => (
                        <label
                          key={opt}
                          className={`flex items-center gap-3 p-3 rounded-md border cursor-pointer transition-colors ${
                            quizAnswers[q.id] === opt
                              ? "border-primary bg-primary/5"
                              : "border-border hover:border-primary/30"
                          }`}
                        >
                          <input
                            type="radio"
                            name={`q-${q.id}`}
                            checked={quizAnswers[q.id] === opt}
                            onChange={() => setQuizAnswers({ ...quizAnswers, [q.id]: opt })}
                            className="w-4 h-4 accent-primary"
                          />
                          <span className="text-sm">{opt}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              ))}

              <div className="flex justify-end pt-2">
                <Button
                  onClick={handleSubmitQuiz}
                  disabled={submittingQuiz || Object.keys(quizAnswers).length < quiz.questions.length}
                  className="gap-1"
                >
                  {submittingQuiz ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                  Submit Quiz
                </Button>
              </div>
            </div>
          )}

          {quiz.attempts.length > 0 && !quizResult && (
            <div className="bg-muted/50 border border-border rounded-lg p-4">
              <h3 className="text-sm font-medium mb-2">Previous Attempts</h3>
              <div className="space-y-1">
                {quiz.attempts.map((a) => (
                  <div key={a.id} className="flex items-center justify-between text-sm">
                    <span className="text-muted-foreground">{format(new Date(a.completedAt), "MMM d, yyyy h:mm a")}</span>
                    <span className={a.passed ? "text-green-700 font-medium" : "text-orange-600"}>
                      {a.score}% — {a.passed ? "Passed" : "Failed"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {view === "certificates" && (
        <>
          <header>
            <h1 className="text-2xl font-serif font-bold text-foreground mb-1">My Certificates</h1>
            <p className="text-muted-foreground text-sm">Certificates earned from completed courses.</p>
          </header>

          {certificates.length === 0 ? (
            <EmptyState
              icon={Award}
              title="No certificates yet"
              description="Complete a course to earn your first certificate."
              action={
                <Button variant="outline" size="sm" onClick={() => setView("catalog")}>
                  Browse courses
                </Button>
              }
            />
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              {certificates.map((cert) => (
                <div
                  key={cert.id}
                  className="bg-card border border-border rounded-xl p-5 hover:border-primary/30 transition-colors cursor-pointer"
                  onClick={() => openCertificateDetail(cert)}
                >
                  <div className="flex items-start gap-3">
                    <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center text-primary shrink-0">
                      <Award className="w-5 h-5" />
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-semibold text-foreground truncate">{cert.courseName}</h3>
                      <p className="text-xs text-muted-foreground font-mono mt-0.5">{cert.certificateNumber}</p>
                      <p className="text-xs text-muted-foreground mt-1">
                        Issued {format(new Date(cert.issuedAt), "MMM d, yyyy")}
                      </p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <Dialog open={certDialogOpen} onOpenChange={setCertDialogOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl">Certificate of Completion</DialogTitle>
            <DialogDescription>Course completion certificate details.</DialogDescription>
          </DialogHeader>
          {selectedCert && (
            <div className="py-4 text-center space-y-4">
              <div className="border-2 border-primary/20 rounded-xl p-8 bg-primary/5">
                <Award className="w-12 h-12 text-primary mx-auto mb-3" />
                <p className="text-sm text-muted-foreground mb-1">This certifies that</p>
                <h2 className="text-xl font-bold text-foreground">
                  {selectedCert.user?.firstName} {selectedCert.user?.lastName}
                </h2>
                <p className="text-sm text-muted-foreground mt-2 mb-1">has successfully completed</p>
                <h3 className="text-lg font-semibold text-primary">{selectedCert.courseName}</h3>
                <div className="mt-4 pt-4 border-t border-border/50">
                  <p className="text-xs text-muted-foreground font-mono">{selectedCert.certificateNumber}</p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Issued {format(new Date(selectedCert.issuedAt), "MMMM d, yyyy")}
                  </p>
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setCertDialogOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

