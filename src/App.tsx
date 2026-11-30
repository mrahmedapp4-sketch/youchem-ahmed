import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { GradeSelection } from './pages/GradeSelection';

// Pages load on demand so students never download the teacher dashboard
// (and vice versa). The login page stays in the main bundle for a fast first paint.
const named = <T extends Record<string, any>, K extends keyof T>(loader: () => Promise<T>, name: K) =>
  lazy(() => loader().then((m) => ({ default: m[name] })));

const StudentProfileGuard = named(() => import('./components/StudentProfileGuard'), 'StudentProfileGuard');
const StudentDashboard = named(() => import('./pages/StudentDashboard'), 'StudentDashboard');
const LessonView = named(() => import('./pages/LessonView'), 'LessonView');
const HomeworkView = named(() => import('./pages/HomeworkView'), 'HomeworkView');

const TeacherLogin = named(() => import('./pages/TeacherLogin'), 'TeacherLogin');
const TeacherAuthGuard = named(() => import('./components/TeacherAuthGuard'), 'TeacherAuthGuard');
const DashboardLayout = named(() => import('./components/DashboardLayout'), 'DashboardLayout');
const Overview = named(() => import('./pages/dashboard/Overview'), 'Overview');
const Codes = named(() => import('./pages/dashboard/Codes'), 'Codes');
const MultiCodes = named(() => import('./pages/dashboard/MultiCodes'), 'MultiCodes');
const UploadVideo = named(() => import('./pages/dashboard/Upload'), 'UploadVideo');
const Quizzes = named(() => import('./pages/dashboard/Quizzes'), 'Quizzes');
const ManualGrades = named(() => import('./pages/dashboard/ManualGrades'), 'ManualGrades');
const Homework = named(() => import('./pages/dashboard/Homework'), 'Homework');
const Students = named(() => import('./pages/dashboard/Students'), 'Students');
const Emails = named(() => import('./pages/dashboard/Emails'), 'Emails');
const TeacherFiles = named(() => import('./pages/dashboard/Files'), 'TeacherFiles');
const StudentFiles = named(() => import('./pages/dashboard/StudentFiles'), 'StudentFiles');
const Settings = named(() => import('./pages/dashboard/Settings'), 'Settings');

function PageLoader() {
  return (
    <div className="min-h-[60vh] flex items-center justify-center" role="status" aria-label="بيتحمل">
      <span className="w-8 h-8 rounded-full border-[3px] border-indigo-500/25 border-t-indigo-500 animate-spin" />
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<PageLoader />}>
        <Routes>
          {/* STUDENT FLOW */}
          <Route path="/" element={<GradeSelection />} />
          <Route path="/exam" element={<Navigate to="/student-dashboard" replace />} />
          <Route element={<StudentProfileGuard />}>
            <Route path="/student-dashboard" element={<StudentDashboard />} />
            <Route path="/lessons/:id" element={<LessonView />} />
            <Route path="/homework/:id" element={<HomeworkView />} />
          </Route>

          {/* TEACHER FLOW */}
          <Route path="/youchem/login" element={<TeacherLogin />} />

          <Route path="/youchem" element={<TeacherAuthGuard />}>
            <Route element={<DashboardLayout />}>
              <Route index element={<Navigate to="/youchem/overview" replace />} />
              <Route path="overview" element={<Overview />} />
              <Route path="codes" element={<Codes />} />
              <Route path="promo-code" element={<Codes mode="promo" />} />
              <Route path="multi-codes" element={<MultiCodes />} />
              <Route path="upload" element={<UploadVideo />} />
              <Route path="quizzes" element={<Quizzes />} />
              <Route path="grades" element={<ManualGrades />} />
              <Route path="quiz-grades" element={<ManualGrades gradeType="quiz" />} />
              <Route path="homework" element={<Homework />} />
              <Route path="students" element={<Students />} />
              <Route path="emails" element={<Emails />} />
              <Route path="files" element={<TeacherFiles />} />
              <Route path="student-files" element={<StudentFiles />} />
              <Route path="settings" element={<Settings />} />
            </Route>
          </Route>

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
