import { Component, EventEmitter, Input, OnInit, Output } from "@angular/core";
import { FormsModule } from "@angular/forms";
import { GroupService, UserService } from "@eda/services/service.index";
import { SharedModule } from "@eda/shared/shared.module";
import { MultiSelectModule } from "primeng/multiselect";
import { EdaDialog2Component } from "@eda/shared/components/shared-components.index";
import { DashboardPage } from "../../pages/dashboard/dashboard.page";

const SEPARATOR = '::';
const ALL_COLUMNS = '*';

@Component({
  selector: 'app-dashboard-read-grant',
  standalone: true,
  imports: [SharedModule, FormsModule, MultiSelectModule, EdaDialog2Component],
  templateUrl: './dashboard-read-grant.modal.html',
  styleUrls: ['./dashboard-read-grant.modal.css'],
})

export class DashboardReadGrantModal implements OnInit {
  @Output() close: EventEmitter<any> = new EventEmitter<any>();
  @Output() apply: EventEmitter<any> = new EventEmitter<any>();
  @Input() dashboard: DashboardPage;

  public users: any[] = [];
  public groups: any[] = [];
  public tables: any[] = [];
  public columns: any[] = [];

  public selectedUsers: any[] = [];
  public selectedGroups: any[] = [];
  public selectedTables: string[] = [];
  public selectedColumns: string[] = [];

  constructor(private userService: UserService, private groupService: GroupService) { }

  ngOnInit(): void {
    this.userService.getUsers().subscribe(
      res => this.users = res.map(user => ({ label: user.name, value: user._id })),
      err => console.log(err)
    );
    this.groupService.getGroups().subscribe(
      res => this.groups = res.map(group => ({ label: group.name, value: group._id })),
      err => console.log(err)
    );

    const modelTables = this.dashboard.dataSource?.model?.tables || [];
    this.tables = modelTables.map((table: any) => ({
      label: table.display_name?.default || table.table_name,
      value: table.table_name,
    }));
    this.columns = modelTables.flatMap((table: any) =>
      (table.columns || []).map((col: any) => ({
        label: `${table.display_name?.default || table.table_name} · ${col.display_name?.default || col.column_name}`,
        value: `${table.table_name}${SEPARATOR}${col.column_name}`,
      }))
    );

    this.loadGrant(this.dashboard.dashboard.config?.sdaReadGrant);
  }

  private loadGrant(grant: any) {
    this.selectedUsers = grant?.users || [];
    this.selectedGroups = grant?.groups || [];
    this.selectedTables = (grant?.tables || []).filter((t: any) => t.columns?.includes(ALL_COLUMNS)).map((t: any) => t.table);
    this.selectedColumns = (grant?.tables || []).flatMap((t: any) =>
      (t.columns || []).filter((c: string) => c !== ALL_COLUMNS).map((c: string) => `${t.table}${SEPARATOR}${c}`)
    );
  }

  /** Selecciona como tablas completas las tablas que usan los paneles del informe. */
  public selectReportTables(): void {
    const used = new Set<string>();
    const knownTables = new Set<string>(this.tables.map((t: any) => t.value));
    (this.dashboard.dashboard.config?.panel || []).forEach((panel: any) => {
      const query = panel.content?.query?.query || {};
      (query.fields || []).forEach((field: any) => {
        if (field.table_id) used.add(String(field.table_id).split('.')[0]);
      });
      (query.filters || []).forEach((filter: any) => {
        if (filter.filter_table) used.add(String(filter.filter_table).split('.')[0]);
      });
      // Paneles SQL: no hay campos de tabla; se detectan las tablas del modelo que aparecen en el SQL.
      if (typeof query.SQLexpression === 'string') {
        knownTables.forEach(table => {
          const escaped = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`, 'i').test(query.SQLexpression)) {
            used.add(table);
          }
        });
      }
    });
    this.selectedTables = Array.from(used);
  }

  public buildGrant() {
    const tables = new Map<string, string[]>();
    this.selectedTables.forEach(table => tables.set(table, [ALL_COLUMNS]));
    this.selectedColumns.forEach(value => {
      const [table, column] = value.split(SEPARATOR);
      if (tables.get(table)?.[0] === ALL_COLUMNS) return;
      tables.set(table, [...(tables.get(table) || []), column]);
    });
    return {
      users: this.selectedUsers,
      groups: this.selectedGroups,
      tables: Array.from(tables.entries()).map(([table, columns]) => ({ table, columns })),
    };
  }

  public onApply(): void {
    this.apply.emit(this.buildGrant());
  }

  public onClose(): void {
    this.close.emit();
  }

  public disableApply(): boolean {
    return false;
  }
}
