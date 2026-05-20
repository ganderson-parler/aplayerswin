import { useState, useEffect } from "react";
import { useToast } from "@/hooks/use-toast";
import { lmsApi } from "@/lib/lms-api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { RichTextEditor } from "@/components/editor/RichTextEditor";
import { stripHtmlTags } from "@/components/lesson/LessonContent";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import {
  BookOpen, Plus, Loader2, MoreVertical, GripVertical, Trash2, Edit,
  Users, ArrowLeft, ClipboardList, ChevronRight, Award, FileQuestion,
} from "lucide-react";
import { format } from "date-fns";

type Course = {
  id: string; name: string; slug: string; description: string | null;
  metadata: { releaseMode?: string; dripIntervalDays?: number } | null;
  memberCount: number; isActive: boolean; createdAt: string;
  lessonCount: number; enrollmentCount: number; privacy: string;
};

type Lesson = {
  id: string; title: string; content: string | null; status: string;
  metadata: { orderIndex?: number } | null; createdAt: string; quizId: string | null;
};

type Student = {
  id: string; userId: number; status: string; progress: number;
  createdAt: string; completedAt: string | null;
  user: { username: string; firstName: string; lastName: string; email: string };
};

type Question = {
  id: string; type: string; question: string; options: string[] | null;
  correctAnswer: string; points: number; orderIndex: number;
};

type ViewMode = "list" | "course" | "students" | "quiz";

export default function AdminCoursesPage() {
  const { toast } = useToast();
  const [courses, setCourses] = useState<Course[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<ViewMode>("list");
  const [selectedCourse, setSelectedCourse] = useState<Course | null>(null);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [selectedQuizId, setSelectedQuizId] = useState<string | null>(null);
  const [selectedLessonForQuiz, setSelectedLessonForQuiz] = useState<string | null>(null);

  const [courseDialogOpen, setCourseDialogOpen] = useState(false);
  const [editingCourse, setEditingCourse] = useState<Course | null>(null);
  const [courseName, setCourseName] = useState("");
  const [courseDesc, setCourseDesc] = useState("");
  const [courseVisibility, setCourseVisibility] = useState("members");
  const [courseReleaseMode, setCourseReleaseMode] = useState("all_at_once");
  const [courseDripDays, setCourseDripDays] = useState("7");
  const [saving, setSaving] = useState(false);

  const [lessonDialogOpen, setLessonDialogOpen] = useState(false);
  const [editingLesson, setEditingLesson] = useState<Lesson | null>(null);
  const [lessonTitle, setLessonTitle] = useState("");
  const [lessonContent, setLessonContent] = useState("");

  const [quizDialogOpen, setQuizDialogOpen] = useState(false);
  const [quizTitle, setQuizTitle] = useState("");
  const [quizPassingScore, setQuizPassingScore] = useState("70");
  const [quizMaxAttempts, setQuizMaxAttempts] = useState("3");

  const [questionDialogOpen, setQuestionDialogOpen] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<Question | null>(null);
  const [qType, setQType] = useState("multiple_choice");
  const [qText, setQText] = useState("");
  const [qOptions, setQOptions] = useState(["", "", "", ""]);
  const [qCorrectAnswer, setQCorrectAnswer] = useState("");
  const [qPoints, setQPoints] = useState("1");

  const loadCourses = async () => {
    setLoading(true);
    try {
      const data = await lmsApi.listCourses();
      setCourses(data);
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
      setLessons(data.lessons || []);
    } catch {
      toast({ variant: "destructive", description: "Failed to load course" });
    }
  };

  const loadStudents = async (courseId: string) => {
    try {
      const data = await lmsApi.getStudents(courseId);
      setStudents(data);
    } catch {
      toast({ variant: "destructive", description: "Failed to load students" });
    }
  };

  const loadQuestions = async (quizId: string) => {
    try {
      const data = await lmsApi.getQuestions(quizId);
      setQuestions(data);
    } catch {
      toast({ variant: "destructive", description: "Failed to load questions" });
    }
  };

  useEffect(() => { loadCourses(); }, []);

  const openCreateCourse = () => {
    setEditingCourse(null);
    setCourseName("");
    setCourseDesc("");
    setCourseVisibility("members");
    setCourseReleaseMode("all_at_once");
    setCourseDripDays("7");
    setCourseDialogOpen(true);
  };

  const openEditCourse = (course: Course) => {
    setEditingCourse(course);
    setCourseName(course.name);
    setCourseDesc(course.description || "");
    setCourseVisibility(course.privacy === "public" ? "public" : "members");
    setCourseReleaseMode(course.metadata?.releaseMode || "all_at_once");
    setCourseDripDays(String(course.metadata?.dripIntervalDays || 7));
    setCourseDialogOpen(true);
  };

  const saveCourse = async () => {
    if (!courseName.trim()) return;
    setSaving(true);
    try {
      const data = {
        name: courseName,
        description: courseDesc || undefined,
        visibility: courseVisibility,
        releaseMode: courseReleaseMode,
        dripIntervalDays: courseReleaseMode === "time_drip" ? parseInt(courseDripDays) : undefined,
      };
      if (editingCourse) {
        await lmsApi.updateCourse(editingCourse.id, data);
        toast({ description: "Course updated" });
      } else {
        await lmsApi.createCourse(data);
        toast({ description: "Course created" });
      }
      setCourseDialogOpen(false);
      loadCourses();
      if (selectedCourse) loadCourseDetail(selectedCourse.id);
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    } finally {
      setSaving(false);
    }
  };

  const deleteCourse = async (id: string) => {
    try {
      await lmsApi.deleteCourse(id);
      toast({ description: "Course deleted" });
      loadCourses();
      if (selectedCourse?.id === id) { setView("list"); setSelectedCourse(null); }
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    }
  };

  const openCourseDetail = async (course: Course) => {
    setSelectedCourse(course);
    await loadCourseDetail(course.id);
    setView("course");
  };

  const openCreateLesson = () => {
    setEditingLesson(null);
    setLessonTitle("");
    setLessonContent("");
    setLessonDialogOpen(true);
  };

  const openEditLesson = (lesson: Lesson) => {
    setEditingLesson(lesson);
    setLessonTitle(lesson.title);
    setLessonContent(lesson.content || "");
    setLessonDialogOpen(true);
  };

  const saveLesson = async () => {
    if (!lessonTitle.trim() || !selectedCourse) return;
    setSaving(true);
    try {
      if (editingLesson) {
        await lmsApi.updateLesson(editingLesson.id, { title: lessonTitle, content: lessonContent });
        toast({ description: "Lesson updated" });
      } else {
        await lmsApi.addLesson(selectedCourse.id, { title: lessonTitle, content: lessonContent });
        toast({ description: "Lesson added" });
      }
      setLessonDialogOpen(false);
      loadCourseDetail(selectedCourse.id);
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    } finally {
      setSaving(false);
    }
  };

  const deleteLesson = async (lessonId: string) => {
    if (!selectedCourse) return;
    try {
      await lmsApi.deleteLesson(lessonId);
      toast({ description: "Lesson deleted" });
      loadCourseDetail(selectedCourse.id);
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    }
  };

  const moveLesson = async (index: number, direction: "up" | "down") => {
    if (!selectedCourse) return;
    const newLessons = [...lessons];
    const swapIndex = direction === "up" ? index - 1 : index + 1;
    if (swapIndex < 0 || swapIndex >= newLessons.length) return;
    [newLessons[index], newLessons[swapIndex]] = [newLessons[swapIndex], newLessons[index]];
    setLessons(newLessons);
    try {
      await lmsApi.reorderLessons(selectedCourse.id, newLessons.map(l => l.id));
    } catch {
      loadCourseDetail(selectedCourse.id);
    }
  };

  const openCreateQuiz = (lessonId: string) => {
    setSelectedLessonForQuiz(lessonId);
    setQuizTitle("");
    setQuizPassingScore("70");
    setQuizMaxAttempts("3");
    setQuizDialogOpen(true);
  };

  const saveQuiz = async () => {
    if (!quizTitle.trim() || !selectedLessonForQuiz) return;
    setSaving(true);
    try {
      const quiz = await lmsApi.createQuiz({
        lessonId: selectedLessonForQuiz,
        title: quizTitle,
        passingScore: parseInt(quizPassingScore),
        maxAttempts: parseInt(quizMaxAttempts),
      });
      toast({ description: "Quiz created" });
      setQuizDialogOpen(false);
      if (selectedCourse) loadCourseDetail(selectedCourse.id);
      setSelectedQuizId(quiz.id);
      setQuestions([]);
      setView("quiz");
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    } finally {
      setSaving(false);
    }
  };

  const deleteQuiz = async (quizId: string) => {
    try {
      await lmsApi.deleteQuiz(quizId);
      toast({ description: "Quiz deleted" });
      if (selectedCourse) loadCourseDetail(selectedCourse.id);
      if (selectedQuizId === quizId) setView("course");
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    }
  };

  const openQuizQuestions = async (quizId: string) => {
    setSelectedQuizId(quizId);
    await loadQuestions(quizId);
    setView("quiz");
  };

  const openCreateQuestion = () => {
    setEditingQuestion(null);
    setQType("multiple_choice");
    setQText("");
    setQOptions(["", "", "", ""]);
    setQCorrectAnswer("");
    setQPoints("1");
    setQuestionDialogOpen(true);
  };

  const openEditQuestion = (q: Question) => {
    setEditingQuestion(q);
    setQType(q.type);
    setQText(q.question);
    setQOptions(q.options ? [...q.options, ...Array(4).fill("")].slice(0, 4) : ["", "", "", ""]);
    setQCorrectAnswer(q.correctAnswer);
    setQPoints(String(q.points));
    setQuestionDialogOpen(true);
  };

  const saveQuestion = async () => {
    if (!qText.trim() || !qCorrectAnswer.trim() || !selectedQuizId) return;
    setSaving(true);
    try {
      const opts = qType !== "short_answer" ? qOptions.filter(o => o.trim()) : undefined;
      const data = {
        type: qType,
        question: qText,
        options: opts,
        correctAnswer: qCorrectAnswer,
        points: parseInt(qPoints),
        orderIndex: editingQuestion ? editingQuestion.orderIndex : questions.length,
      };
      if (editingQuestion) {
        await lmsApi.updateQuestion(editingQuestion.id, data);
        toast({ description: "Question updated" });
      } else {
        await lmsApi.addQuestion(selectedQuizId, data as any);
        toast({ description: "Question added" });
      }
      setQuestionDialogOpen(false);
      loadQuestions(selectedQuizId);
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    } finally {
      setSaving(false);
    }
  };

  const deleteQuestion = async (questionId: string) => {
    if (!selectedQuizId) return;
    try {
      await lmsApi.deleteQuestion(questionId);
      toast({ description: "Question deleted" });
      loadQuestions(selectedQuizId);
    } catch (e: any) {
      toast({ variant: "destructive", description: e.message });
    }
  };

  const goBack = () => {
    if (view === "quiz") { setView("course"); return; }
    if (view === "students") { setView("course"); return; }
    if (view === "course") { setView("list"); setSelectedCourse(null); loadCourses(); return; }
  };

  if (loading && view === "list") {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {view !== "list" && (
        <Button variant="ghost" size="sm" className="gap-1 -ml-2" onClick={goBack}>
          <ArrowLeft className="w-4 h-4" />
          Back
        </Button>
      )}

      {view === "list" && (
        <>
          <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
            <div>
              <h1 className="text-3xl font-serif font-bold text-foreground mb-2">Courses</h1>
              <p className="text-muted-foreground">Create and manage learning courses for your community.</p>
            </div>
            <Button onClick={openCreateCourse} className="gap-2">
              <Plus className="w-4 h-4" /> New Course
            </Button>
          </header>

          {courses.length === 0 ? (
            <EmptyState
              icon={BookOpen}
              title="No courses yet"
              description="Build your first course to start teaching the brotherhood."
              action={
                <Button onClick={openCreateCourse} className="gap-2">
                  <Plus className="w-4 h-4" /> Create Course
                </Button>
              }
            />
          ) : (
            <div className="grid gap-4">
              {courses.map((course) => (
                <div
                  key={course.id}
                  className="bg-card border border-border rounded-xl p-5 hover:border-primary/30 transition-colors cursor-pointer group"
                  onClick={() => openCourseDetail(course)}
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <h3 className="text-lg font-semibold text-foreground group-hover:text-primary transition-colors truncate">
                          {course.name}
                        </h3>
                        <Badge variant="secondary" className="text-xs shrink-0">
                          {course.metadata?.releaseMode?.replace(/_/g, " ") || "all at once"}
                        </Badge>
                      </div>
                      {course.description && (
                        <p className="text-sm text-muted-foreground line-clamp-1 mb-2">{course.description}</p>
                      )}
                      <div className="flex items-center gap-4 text-xs text-muted-foreground">
                        <span className="flex items-center gap-1">
                          <BookOpen className="w-3.5 h-3.5" /> {course.lessonCount} lessons
                        </span>
                        <span className="flex items-center gap-1">
                          <Users className="w-3.5 h-3.5" /> {course.enrollmentCount} enrolled
                        </span>
                        <span>{format(new Date(course.createdAt), "MMM d, yyyy")}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="h-8 w-8">
                            <MoreVertical className="w-4 h-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onClick={() => openEditCourse(course)}>
                            <Edit className="w-4 h-4 mr-2" /> Edit
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => { setSelectedCourse(course); loadStudents(course.id); setView("students"); }}>
                            <Users className="w-4 h-4 mr-2" /> View Students
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem onClick={() => deleteCourse(course.id)} className="text-destructive">
                            <Trash2 className="w-4 h-4 mr-2" /> Delete
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                      <ChevronRight className="w-4 h-4 text-muted-foreground" />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {view === "course" && selectedCourse && (
        <>
          <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
            <div>
              <h1 className="text-2xl font-serif font-bold text-foreground mb-1">{selectedCourse.name}</h1>
              {selectedCourse.description && (
                <p className="text-muted-foreground text-sm">{selectedCourse.description}</p>
              )}
              <div className="flex items-center gap-3 mt-2 text-xs text-muted-foreground">
                <Badge variant="outline">{selectedCourse.metadata?.releaseMode?.replace(/_/g, " ") || "all at once"}</Badge>
                <span>{selectedCourse.enrollmentCount} enrolled</span>
              </div>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => { loadStudents(selectedCourse.id); setView("students"); }}>
                <Users className="w-4 h-4 mr-1" /> Students
              </Button>
              <Button variant="outline" size="sm" onClick={() => openEditCourse(selectedCourse)}>
                <Edit className="w-4 h-4 mr-1" /> Edit
              </Button>
              <Button size="sm" onClick={openCreateLesson}>
                <Plus className="w-4 h-4 mr-1" /> Add Lesson
              </Button>
            </div>
          </header>

          {lessons.length === 0 ? (
            <EmptyState
              icon={ClipboardList}
              title="No lessons yet"
              description="Add lessons to bring your course to life."
              action={
                <Button onClick={openCreateLesson} size="sm" className="gap-1">
                  <Plus className="w-4 h-4" /> Add Lesson
                </Button>
              }
            />
          ) : (
            <div className="space-y-2">
              {lessons.map((lesson, index) => (
                <div key={lesson.id} className="bg-card border border-border rounded-lg p-4 flex items-center gap-3 group">
                  <div className="flex flex-col gap-0.5">
                    <Button variant="ghost" size="icon" className="h-5 w-5" disabled={index === 0} onClick={() => moveLesson(index, "up")}>
                      <GripVertical className="w-3 h-3 rotate-90" />
                    </Button>
                    <Button variant="ghost" size="icon" className="h-5 w-5" disabled={index === lessons.length - 1} onClick={() => moveLesson(index, "down")}>
                      <GripVertical className="w-3 h-3 rotate-90" />
                    </Button>
                  </div>
                  <span className="w-8 h-8 rounded-full bg-muted flex items-center justify-center text-xs font-medium text-muted-foreground shrink-0">
                    {index + 1}
                  </span>
                  <div className="flex-1 min-w-0">
                    <h4 className="font-medium text-foreground truncate">{lesson.title}</h4>
                    {lesson.content && <p className="text-sm text-muted-foreground line-clamp-1">{stripHtmlTags(lesson.content)}</p>}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {lesson.quizId ? (
                      <Badge variant="secondary" className="gap-1 cursor-pointer" onClick={() => openQuizQuestions(lesson.quizId!)}>
                        <FileQuestion className="w-3 h-3" /> Quiz
                      </Badge>
                    ) : (
                      <Button variant="ghost" size="sm" className="text-xs h-7" onClick={() => openCreateQuiz(lesson.id)}>
                        <FileQuestion className="w-3 h-3 mr-1" /> Add Quiz
                      </Button>
                    )}
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-7 w-7 opacity-0 group-hover:opacity-100 transition-opacity">
                          <MoreVertical className="w-4 h-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => openEditLesson(lesson)}>
                          <Edit className="w-4 h-4 mr-2" /> Edit
                        </DropdownMenuItem>
                        {lesson.quizId && (
                          <DropdownMenuItem onClick={() => openQuizQuestions(lesson.quizId!)}>
                            <FileQuestion className="w-4 h-4 mr-2" /> Edit Quiz
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                        {lesson.quizId && (
                          <DropdownMenuItem onClick={() => deleteQuiz(lesson.quizId!)} className="text-destructive">
                            <Trash2 className="w-4 h-4 mr-2" /> Delete Quiz
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem onClick={() => deleteLesson(lesson.id)} className="text-destructive">
                          <Trash2 className="w-4 h-4 mr-2" /> Delete Lesson
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {view === "students" && selectedCourse && (
        <>
          <header>
            <h1 className="text-2xl font-serif font-bold text-foreground mb-1">Enrolled Students</h1>
            <p className="text-muted-foreground text-sm">{selectedCourse.name}</p>
          </header>

          {students.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No students enrolled"
              description="Students will appear here once they enroll in this course."
            />
          ) : (
            <div className="bg-card border border-border rounded-xl overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Student</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Progress</TableHead>
                    <TableHead>Enrolled</TableHead>
                    <TableHead>Completed</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {students.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell>
                        <div>
                          <p className="font-medium">{s.user.firstName} {s.user.lastName}</p>
                          <p className="text-xs text-muted-foreground">{s.user.email}</p>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={s.status === "completed" ? "default" : "secondary"}>
                          {s.status}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2 w-32">
                          <Progress value={s.progress} className="h-2" />
                          <span className="text-xs text-muted-foreground w-10">{Math.round(s.progress)}%</span>
                        </div>
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {format(new Date(s.createdAt), "MMM d, yyyy")}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {s.completedAt ? format(new Date(s.completedAt), "MMM d, yyyy") : "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </>
      )}

      {view === "quiz" && selectedQuizId && (
        <>
          <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
            <div>
              <h1 className="text-2xl font-serif font-bold text-foreground mb-1">Quiz Questions</h1>
              <p className="text-muted-foreground text-sm">{questions.length} questions</p>
            </div>
            <Button size="sm" onClick={openCreateQuestion} className="gap-1">
              <Plus className="w-4 h-4" /> Add Question
            </Button>
          </header>

          {questions.length === 0 ? (
            <EmptyState
              icon={FileQuestion}
              title="No questions yet"
              description="Add questions to bring this quiz to life."
              action={
                <Button onClick={openCreateQuestion} size="sm" className="gap-1">
                  <Plus className="w-4 h-4" /> Add Question
                </Button>
              }
            />
          ) : (
            <div className="space-y-3">
              {questions.map((q, i) => (
                <div key={q.id} className="bg-card border border-border rounded-lg p-4 group">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="w-6 h-6 rounded-full bg-primary/10 text-primary flex items-center justify-center text-xs font-medium shrink-0">
                          {i + 1}
                        </span>
                        <Badge variant="outline" className="text-xs">{q.type.replace(/_/g, " ")}</Badge>
                        <Badge variant="secondary" className="text-xs">{q.points} pt{q.points !== 1 ? "s" : ""}</Badge>
                      </div>
                      <p className="font-medium text-foreground mt-2">{q.question}</p>
                      {q.options && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {(q.options as string[]).map((opt, j) => (
                            <span
                              key={j}
                              className={`text-xs px-2 py-1 rounded-md ${
                                opt === q.correctAnswer
                                  ? "bg-green-100 text-green-800 font-medium border border-green-300"
                                  : "bg-muted text-muted-foreground"
                              }`}
                            >
                              {opt}
                            </span>
                          ))}
                        </div>
                      )}
                      {q.type === "short_answer" && (
                        <p className="text-xs text-green-700 mt-2">Answer: {q.correctAnswer}</p>
                      )}
                    </div>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon" className="h-7 w-7 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
                          <MoreVertical className="w-4 h-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onClick={() => openEditQuestion(q)}>
                          <Edit className="w-4 h-4 mr-2" /> Edit
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onClick={() => deleteQuestion(q.id)} className="text-destructive">
                          <Trash2 className="w-4 h-4 mr-2" /> Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <Dialog open={courseDialogOpen} onOpenChange={setCourseDialogOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl">{editingCourse ? "Edit Course" : "New Course"}</DialogTitle>
            <DialogDescription>
              {editingCourse ? "Update course settings." : "Set up a new learning course."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <label className="text-sm font-medium mb-1.5 block">Name *</label>
              <Input value={courseName} onChange={(e) => setCourseName(e.target.value)} placeholder="e.g. Leadership Fundamentals" />
            </div>
            <div>
              <label className="text-sm font-medium mb-1.5 block">Description</label>
              <Textarea value={courseDesc} onChange={(e) => setCourseDesc(e.target.value)} placeholder="What will students learn?" rows={3} />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium mb-1.5 block">Visibility</label>
                <Select value={courseVisibility} onValueChange={setCourseVisibility}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="public">Public</SelectItem>
                    <SelectItem value="members">Members Only</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <label className="text-sm font-medium mb-1.5 block">Release Mode</label>
                <Select value={courseReleaseMode} onValueChange={setCourseReleaseMode}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all_at_once">All at once</SelectItem>
                    <SelectItem value="lesson_by_completion">Sequential</SelectItem>
                    <SelectItem value="time_drip">Time drip</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            {courseReleaseMode === "time_drip" && (
              <div>
                <label className="text-sm font-medium mb-1.5 block">Drip Interval (days)</label>
                <Input type="number" value={courseDripDays} onChange={(e) => setCourseDripDays(e.target.value)} min={1} />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setCourseDialogOpen(false)}>Cancel</Button>
            <Button onClick={saveCourse} disabled={saving || !courseName.trim()}>
              {saving && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              {editingCourse ? "Save Changes" : "Create Course"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={lessonDialogOpen} onOpenChange={setLessonDialogOpen}>
        <DialogContent className="sm:max-w-[700px] max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl">{editingLesson ? "Edit Lesson" : "Add Lesson"}</DialogTitle>
            <DialogDescription>
              {editingLesson ? "Update lesson content." : "Add a new lesson to this course."}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <label className="text-sm font-medium mb-1.5 block">Title *</label>
              <Input value={lessonTitle} onChange={(e) => setLessonTitle(e.target.value)} placeholder="Lesson title" />
            </div>
            <div>
              <label className="text-sm font-medium mb-1.5 block">Content</label>
              <RichTextEditor content={lessonContent} onChange={setLessonContent} placeholder="Write your lesson content..." />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setLessonDialogOpen(false)}>Cancel</Button>
            <Button onClick={saveLesson} disabled={saving || !lessonTitle.trim()}>
              {saving && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              {editingLesson ? "Save Changes" : "Add Lesson"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={quizDialogOpen} onOpenChange={setQuizDialogOpen}>
        <DialogContent className="sm:max-w-[450px]">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl">Create Quiz</DialogTitle>
            <DialogDescription>Add an auto-graded quiz to this lesson.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <label className="text-sm font-medium mb-1.5 block">Title *</label>
              <Input value={quizTitle} onChange={(e) => setQuizTitle(e.target.value)} placeholder="Quiz title" />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="text-sm font-medium mb-1.5 block">Passing Score (%)</label>
                <Input type="number" value={quizPassingScore} onChange={(e) => setQuizPassingScore(e.target.value)} min={1} max={100} />
              </div>
              <div>
                <label className="text-sm font-medium mb-1.5 block">Max Attempts</label>
                <Input type="number" value={quizMaxAttempts} onChange={(e) => setQuizMaxAttempts(e.target.value)} min={0} />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setQuizDialogOpen(false)}>Cancel</Button>
            <Button onClick={saveQuiz} disabled={saving || !quizTitle.trim()}>
              {saving && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              Create Quiz
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={questionDialogOpen} onOpenChange={setQuestionDialogOpen}>
        <DialogContent className="sm:max-w-[550px]">
          <DialogHeader>
            <DialogTitle className="font-serif text-xl">{editingQuestion ? "Edit Question" : "Add Question"}</DialogTitle>
            <DialogDescription>Configure the question and correct answer.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div>
              <label className="text-sm font-medium mb-1.5 block">Type</label>
              <Select value={qType} onValueChange={(v) => {
                setQType(v);
                if (v === "true_false") { setQOptions(["True", "False", "", ""]); setQCorrectAnswer(""); }
              }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="multiple_choice">Multiple Choice</SelectItem>
                  <SelectItem value="true_false">True / False</SelectItem>
                  <SelectItem value="short_answer">Short Answer</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <label className="text-sm font-medium mb-1.5 block">Question *</label>
              <Textarea value={qText} onChange={(e) => setQText(e.target.value)} placeholder="Enter your question" rows={2} />
            </div>
            {qType !== "short_answer" && (
              <div>
                <label className="text-sm font-medium mb-1.5 block">Options</label>
                <div className="space-y-2">
                  {qOptions.map((opt, i) => (
                    <div key={`opt-${i}`} className="flex items-center gap-2">
                      <Input
                        value={opt}
                        onChange={(e) => { const n = [...qOptions]; n[i] = e.target.value; setQOptions(n); }}
                        placeholder={`Option ${i + 1}`}
                        disabled={qType === "true_false"}
                        className="flex-1"
                      />
                      <input
                        type="radio"
                        name="correct"
                        checked={qCorrectAnswer === opt && opt !== ""}
                        onChange={() => setQCorrectAnswer(opt)}
                        disabled={!opt.trim()}
                        className="w-4 h-4 accent-primary"
                      />
                    </div>
                  ))}
                  <p className="text-xs text-muted-foreground">Select the radio button next to the correct answer.</p>
                </div>
              </div>
            )}
            {qType === "short_answer" && (
              <div>
                <label className="text-sm font-medium mb-1.5 block">Correct Answer *</label>
                <Input value={qCorrectAnswer} onChange={(e) => setQCorrectAnswer(e.target.value)} placeholder="Expected answer" />
              </div>
            )}
            <div>
              <label className="text-sm font-medium mb-1.5 block">Points</label>
              <Input type="number" value={qPoints} onChange={(e) => setQPoints(e.target.value)} min={1} className="w-24" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setQuestionDialogOpen(false)}>Cancel</Button>
            <Button onClick={saveQuestion} disabled={saving || !qText.trim() || !qCorrectAnswer.trim()}>
              {saving && <Loader2 className="w-4 h-4 animate-spin mr-2" />}
              {editingQuestion ? "Save Changes" : "Add Question"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
